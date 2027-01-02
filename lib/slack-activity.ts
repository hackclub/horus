import type { Ticket, TicketActivity } from "@/types/nephthys";
import { describeError } from "./errors";
import { redis } from "./redis";

// Nephthys has no "last reply" field, so Horus reads it from Slack: one
// paginated conversations.history over the channel gives every thread's
// latest_reply, and conversations.replies is only called for threads whose
// latest reply changed since the last sync (to learn who wrote it).
// Only timestamps and "user / helper / bot" are stored, never message text.

const SLACK_API = "https://slack.com/api";
const HISTORY_PAGE = 999;
/** Reply lookups per instance per run; the rest catch up on later runs. */
const MAX_REPLY_LOOKUPS = 80;
const LOOKUP_CONCURRENCY = 4;

type StoredThread = { latestReply: string } & TicketActivity;
export type StoredActivity = {
  syncedAt: string;
  threads: Record<string, StoredThread>;
};

type SlackMessage = {
  ts: string;
  user?: string;
  bot_id?: string;
  bot_profile?: unknown;
  subtype?: string;
  latest_reply?: string;
};

class SlackRateLimited extends Error {}

const keyFor = (instanceId: string) => `ticketActivity:${instanceId}`;
const tsToIso = (ts: string) =>
  new Date(Number.parseFloat(ts) * 1000).toISOString();

async function slack<T>(
  method: string,
  params: Record<string, string | number | boolean | undefined>,
  token: string,
): Promise<T> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined) query.set(k, String(v));
  const res = await fetch(`${SLACK_API}/${method}?${query}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (res.status === 429) throw new SlackRateLimited(method);
  const body = (await res.json()) as { ok: boolean; error?: string } & T;
  if (!body.ok) throw new Error(`slack ${method}: ${body.error}`);
  return body;
}

/** Who wrote a reply, relative to the ticket's opener. */
export function replyAuthor(
  message: SlackMessage,
  openedBy: string | undefined,
): TicketActivity["by"] {
  if (
    message.bot_id ||
    message.bot_profile ||
    message.subtype === "bot_message"
  )
    return "bot";
  return message.user && message.user === openedBy ? "user" : "helper";
}

export async function syncTicketActivity({
  instanceId,
  channel,
  tickets,
  token,
}: {
  instanceId: string;
  channel: string;
  tickets: Ticket[];
  token: string;
}) {
  const previous = await readActivity(instanceId);
  const byTs = new Map(tickets.map((t) => [t.message_ts, t]));
  if (byTs.size === 0) {
    await redis.set(keyFor(instanceId), {
      syncedAt: new Date().toISOString(),
      threads: {},
    } satisfies StoredActivity);
    return { threads: 0, looked: 0, rateLimited: false };
  }

  const oldest = Math.min(
    ...tickets.map((t) => Number.parseFloat(t.message_ts)),
  );
  const latest = new Map<string, string>();
  let cursor: string | undefined;
  do {
    const page = await slack<{
      messages: SlackMessage[];
      response_metadata?: { next_cursor?: string };
    }>(
      "conversations.history",
      { channel, oldest: (oldest - 1).toFixed(6), limit: HISTORY_PAGE, cursor },
      token,
    );
    for (const m of page.messages)
      if (m.latest_reply && byTs.has(m.ts)) latest.set(m.ts, m.latest_reply);
    cursor = page.response_metadata?.next_cursor || undefined;
  } while (cursor && latest.size < byTs.size);

  const threads: StoredActivity["threads"] = {};
  const stale: string[] = [];
  for (const [ts, latestReply] of latest) {
    const prev = previous?.threads[ts];
    if (prev) threads[ts] = prev; // kept even if outdated, until looked up
    if (prev?.latestReply !== latestReply) stale.push(ts);
  }

  // Newest activity first: that's what changes the dashboard most.
  stale.sort((a, b) =>
    (latest.get(b) ?? "").localeCompare(latest.get(a) ?? ""),
  );
  const queue = stale.slice(0, MAX_REPLY_LOOKUPS);
  let looked = 0;
  let rateLimited = false;

  async function worker() {
    while (queue.length && !rateLimited) {
      const ts = queue.shift() as string;
      const latestReply = latest.get(ts) as string;
      try {
        const { messages } = await slack<{ messages: SlackMessage[] }>(
          "conversations.replies",
          { channel, ts, oldest: latestReply, inclusive: true, limit: 5 },
          token,
        );
        const last = messages.at(-1);
        if (!last || last.ts === ts) continue;
        threads[ts] = {
          latestReply,
          at: tsToIso(last.ts),
          by: replyAuthor(last, byTs.get(ts)?.opened_by?.slack_id),
        };
        looked++;
      } catch (error) {
        if (error instanceof SlackRateLimited) rateLimited = true;
        else console.warn(`[slack-activity] ${ts}: ${describeError(error)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: LOOKUP_CONCURRENCY }, worker));

  await redis.set(keyFor(instanceId), {
    syncedAt: new Date().toISOString(),
    threads,
  } satisfies StoredActivity);
  return { threads: Object.keys(threads).length, looked, rateLimited };
}

export async function readActivity(
  instanceId: string,
): Promise<StoredActivity | null> {
  try {
    const stored = await redis.get<StoredActivity>(keyFor(instanceId));
    return stored && typeof stored === "object" ? stored : null;
  } catch (error) {
    console.warn(`[slack-activity] read failed: ${describeError(error)}`);
    return null;
  }
}

/** Tickets with their synced Slack activity, where there is any. */
export function withActivity(
  tickets: Ticket[],
  stored: StoredActivity | null,
): Ticket[] {
  if (!stored) return tickets;
  return tickets.map((t) => {
    const thread = stored.threads[t.message_ts];
    return thread ? { ...t, activity: { at: thread.at, by: thread.by } } : t;
  });
}
