import {
  CHAT_FOCUS_LIMIT,
  CHAT_HISTORY_LIMIT,
  CHAT_MESSAGE_LIMIT,
  chatMessages,
} from "@/lib/ai-prompts";
import {
  aiErrorResponse,
  isSameOrigin,
  jsonError,
  ndjsonStream,
  readJsonBody,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { isErrorResponse } from "@/lib/errors";
import {
  budgetFor,
  type ChatMessage,
  chatStream,
  type StreamEvent,
} from "@/lib/hackclub-ai";
import { getTicket } from "@/lib/nephthys";
import { readActivity, withActivity } from "@/lib/slack-activity";
import { getAiConfig } from "@/lib/user-keys";
import {
  getInstanceBySlug,
  getOpenEscalations,
  loadViewerTickets,
  resolveViewerKey,
} from "@/lib/viewer";
import type { Ticket } from "@/types/nephthys";

export const maxDuration = 60;

const CHAT_MAX_TOKENS = 1_500;

/**
 * Chat about an instance's queue, streamed as NDJSON (see ndjsonStream).
 *
 * The client only sends the conversation. The context (every open and
 * in-progress ticket, Slack reply activity, escalations, and the full
 * message of any ticket mentioned by number) is rebuilt here on every turn
 * from what this viewer may see, so message text still only reaches members
 * and nothing in it has to be trusted from the browser.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return jsonError("Forbidden", "Cross-site request refused.", 403);
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return jsonError("Unauthorized", "Sign in first.", 401);

  const body = await readJsonBody(request);
  const slug = body?.slug;
  const history = parseHistory(body?.messages);
  if (typeof slug !== "string" || slug.length > 100 || !history) {
    return jsonError("InvalidInput", "Malformed request.", 400);
  }

  const ai = await getAiConfig(session.user.id);
  if (!ai) {
    return jsonError(
      "KeyNotSet",
      "Add your Hack Club AI key in Preferences → AI first.",
      400,
    );
  }

  const instance = await getInstanceBySlug(slug);
  if (!instance) return jsonError("NotFound", "Unknown instance.", 404);

  const [loaded, activity] = await Promise.all([
    loadViewerTickets(instance, session.user.id, {
      status: "OPEN,IN_PROGRESS",
    }),
    readActivity(instance.instanceId),
  ]);
  if (isErrorResponse(loaded)) {
    return jsonError(loaded.error, "Couldn't load the queue.", 502);
  }
  const member =
    loaded.access !== "signed-out" && loaded.access !== "not-member";
  const tickets = withActivity(loaded.tickets, activity);

  const [escalations, focus] = await Promise.all([
    member ? getOpenEscalations(instance.instanceId) : null,
    member ? mentionedTickets(instance, session.user.id, history, tickets) : [],
  ]);

  let events: AsyncGenerator<StreamEvent>;
  try {
    events = await chatStream({
      apiKey: ai.apiKey,
      model: ai.model,
      messages: chatMessages(
        {
          instanceName: instance.name,
          viewer: {
            name: session.user.name,
            slackId: session.user.slack_id ?? null,
          },
          now: Date.now(),
          tickets,
          escalations,
          focus,
          activitySyncedAt: activity?.syncedAt ?? null,
        },
        history,
      ),
      ...(await budgetFor(ai.model, CHAT_MAX_TOKENS)),
      signal: request.signal,
    });
  } catch (error) {
    return aiErrorResponse(error, "ai chat");
  }

  return ndjsonStream(events, request, "ai chat");
}

/** Alternating turns ending with the helper's; anything else is refused. */
function parseHistory(value: unknown): ChatMessage[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const messages: ChatMessage[] = [];
  for (const m of value.slice(-CHAT_HISTORY_LIMIT)) {
    if (
      !m ||
      (m.role !== "user" && m.role !== "assistant") ||
      typeof m.content !== "string" ||
      !m.content.trim()
    )
      return null;
    messages.push({
      role: m.role,
      content: m.content.slice(0, CHAT_MESSAGE_LIMIT),
    });
  }
  return messages.at(-1)?.role === "user" ? messages : null;
}

/**
 * The full message of tickets mentioned as #id in the latest turn, fetched
 * with the instance key, so "how do I answer #1234" works even for a closed
 * ticket. Members only; silently skipped when there's no key.
 */
async function mentionedTickets(
  instance: NonNullable<Awaited<ReturnType<typeof getInstanceBySlug>>>,
  userId: string,
  history: ChatMessage[],
  tickets: Ticket[],
): Promise<Ticket[]> {
  const ids = [
    ...new Set(
      [...(history.at(-1)?.content.matchAll(/#(\d{1,9})\b/g) ?? [])].map((m) =>
        Number(m[1]),
      ),
    ),
  ].slice(0, CHAT_FOCUS_LIMIT);
  if (ids.length === 0) return [];

  const viewer = await resolveViewerKey(instance, userId);
  const apiKey = viewer.key?.apiKey;
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const found = await Promise.all(
    ids.map(async (id) => {
      if (!apiKey) return byId.get(id) ?? null;
      try {
        const ticket = await getTicket(instance.host, id, apiKey);
        return { ...ticket, activity: byId.get(id)?.activity };
      } catch {
        return byId.get(id) ?? null;
      }
    }),
  );
  return found.filter((t): t is Ticket => !!t);
}
