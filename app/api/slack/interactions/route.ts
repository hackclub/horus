import { after } from "next/server";
import { describeError } from "@/lib/errors";
import { createEscalation } from "@/lib/escalations";
import {
  parseTicketRef,
  slack,
  slackEscape,
  verifySlackRequest,
} from "@/lib/slack";
import {
  ESCALATE_CALLBACK,
  ESCALATE_MESSAGE_SHORTCUT,
  type EscalateMetadata,
  escalateModal,
  horusUserBySlackId,
  isMember,
  openTicketByTs,
  pickInstance,
  resolveTicketRef,
} from "@/lib/slack-commands";
import { SlackMessageLink } from "@/lib/utils";
import { getInstanceBySlug } from "@/lib/viewer";

type MessageAction = {
  type: "message_action";
  callback_id: string;
  trigger_id: string;
  response_url?: string;
  user: { id: string };
  channel: { id: string };
  message: { ts: string; thread_ts?: string };
};

type ViewSubmission = {
  type: "view_submission";
  user: { id: string };
  view: {
    callback_id: string;
    private_metadata: string;
    state: {
      values: Record<
        string,
        Record<
          string,
          { value?: string | null; selected_option?: { value: string } | null }
        >
      >;
    };
  };
};

/** Keeps the modal open with the message under a field. */
const fieldError = (block: string, message: string) =>
  Response.json({ response_action: "errors", errors: { [block]: message } });

/**
 * Slack interactivity: submissions of the modals `/horus` opens. Everything
 * is checked again here (signature, account, membership, ticket), since the
 * modal's contents come back from Slack's client.
 */
export async function POST(request: Request) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (!secret) return new Response("Slack isn't set up.", { status: 503 });

  const raw = await request.text();
  if (!verifySlackRequest(raw, request.headers, secret))
    return new Response("Bad signature", { status: 401 });

  let payload: ViewSubmission | MessageAction;
  try {
    payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "");
  } catch {
    return new Response("Bad payload", { status: 400 });
  }
  if (
    payload.type === "message_action" &&
    payload.callback_id === ESCALATE_MESSAGE_SHORTCUT
  )
    return escalateFromMessage(payload);
  if (
    payload.type !== "view_submission" ||
    payload.view?.callback_id !== ESCALATE_CALLBACK
  )
    return new Response(null, { status: 200 });

  let meta: EscalateMetadata;
  try {
    meta = JSON.parse(payload.view.private_metadata);
  } catch {
    return new Response("Bad metadata", { status: 400 });
  }
  const values = payload.view.state.values;

  const user = await horusUserBySlackId(payload.user.id);
  const instance = await getInstanceBySlug(String(meta.slug));
  if (!user || !instance || !(await isMember(instance, user.id)))
    return fieldError("ticket", "Only members of this instance can escalate.");

  const ref = parseTicketRef(values.ticket?.value?.value ?? "");
  if (!ref)
    return fieldError("ticket", "Paste a ticket number or a thread link.");
  let ticketId: number | null;
  try {
    ticketId = await resolveTicketRef(instance, ref);
  } catch (error) {
    console.warn(`[slack escalate] ticket lookup: ${describeError(error)}`);
    return fieldError("ticket", "Couldn't reach Nephthys. Try again?");
  }
  if (!ticketId)
    return fieldError("ticket", "That thread isn't an open ticket.");

  const res = await createEscalation({
    instance,
    by: user,
    ticketId,
    note: values.note?.value?.value ?? "",
    assigneeId: values.assignee?.value?.selected_option?.value ?? null,
  });
  if (!res.ok) return fieldError("ticket", res.message);

  // Confirm in the channel it came from, only to its author.
  tellUser(
    meta.responseUrl ?? undefined,
    res.warning ??
      (res.posted
        ? `Escalated #${res.ticketId} and posted it to <#${instance.escalationChannel}>.`
        : `Escalated #${res.ticketId}. It's on the ${instance.name} dashboard until someone resolves it.`),
  );

  return Response.json({ response_action: "clear" });
}

/** Tells only the person who clicked, in the channel they clicked in. */
function tellUser(responseUrl: string | undefined, text: string) {
  if (!responseUrl?.startsWith("https://hooks.slack.com/")) return;
  after(() =>
    fetch(responseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response_type: "ephemeral", text }),
      signal: AbortSignal.timeout(10_000),
    })
      .then(() => undefined)
      .catch((error) =>
        console.warn(`[slack escalate] tell user: ${describeError(error)}`),
      ),
  );
}

/**
 * "Escalate with Horus" on any message in a ticket thread: the thread's root
 * is the ticket, so nobody has to find its number. The modal opens at once
 * (Slack's trigger_id only lasts 3 seconds), prefilled with the thread link,
 * and then shows which ticket it found.
 */
async function escalateFromMessage(action: MessageAction) {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) return new Response(null, { status: 200 });

  const user = await horusUserBySlackId(action.user.id);
  if (!user) {
    tellUser(
      action.response_url,
      `You don't have a Horus account yet. Sign in once at ${process.env.BETTER_AUTH_URL ?? "Horus"} and try again.`,
    );
    return new Response(null, { status: 200 });
  }
  const picked = await pickInstance(user.id, action.channel.id, null);
  if ("error" in picked) {
    tellUser(action.response_url, picked.error);
    return new Response(null, { status: 200 });
  }
  const { instance } = picked;

  const rootTs = action.message.thread_ts ?? action.message.ts;
  const link = SlackMessageLink(action.channel.id, rootTs, false).trim();
  const meta = {
    slug: instance.slug,
    responseUrl: action.response_url ?? null,
  };

  let viewId: string;
  let hash: string;
  try {
    ({
      view: { id: viewId, hash },
    } = await slack<{ view: { id: string; hash: string } }>(
      "views.open",
      {
        trigger_id: action.trigger_id,
        view: JSON.stringify(
          await escalateModal(instance, link, meta, "_Finding the ticket…_"),
        ),
      },
      token,
      { post: true },
    ));
  } catch (error) {
    console.error(`[slack shortcut] views.open: ${describeError(error)}`);
    tellUser(
      action.response_url,
      "Couldn't open the escalate dialog. Try again?",
    );
    return new Response(null, { status: 200 });
  }

  after(async () => {
    let found: string;
    try {
      const ticket = await openTicketByTs(instance, rootTs);
      found = ticket
        ? `*#${ticket.id}* ${slackEscape(ticket.title || "Untitled ticket")}`
        : ":warning: This thread isn't an open ticket on this instance. Paste a ticket number below instead.";
    } catch (error) {
      console.warn(`[slack shortcut] lookup: ${describeError(error)}`);
      found =
        "_Couldn't reach Nephthys to check the ticket. It's checked again when you submit._";
    }
    try {
      await slack(
        "views.update",
        {
          view_id: viewId,
          // Refused if the helper already submitted or closed it: fine.
          hash,
          view: JSON.stringify(
            await escalateModal(instance, link, meta, found),
          ),
        },
        token,
        { post: true },
      );
    } catch (error) {
      console.warn(`[slack shortcut] views.update: ${describeError(error)}`);
    }
  });

  return new Response(null, { status: 200 });
}
