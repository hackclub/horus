import { after } from "next/server";
import { describeError } from "@/lib/errors";
import { createEscalation } from "@/lib/escalations";
import { parseTicketRef, verifySlackRequest } from "@/lib/slack";
import {
  ESCALATE_CALLBACK,
  type EscalateMetadata,
  horusUserBySlackId,
  isMember,
  resolveTicketRef,
} from "@/lib/slack-commands";
import { getInstanceBySlug } from "@/lib/viewer";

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

  let payload: ViewSubmission;
  try {
    payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "");
  } catch {
    return new Response("Bad payload", { status: 400 });
  }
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

  // Confirm in the channel the command came from, only to its author.
  const responseUrl = meta.responseUrl;
  if (responseUrl?.startsWith("https://hooks.slack.com/"))
    after(async () => {
      const text =
        res.warning ??
        (res.posted
          ? `Escalated #${res.ticketId} and posted it to <#${instance.escalationChannel}>.`
          : `Escalated #${res.ticketId}. It's on the ${instance.name} dashboard until someone resolves it.`);
      await fetch(responseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ response_type: "ephemeral", text }),
        signal: AbortSignal.timeout(10_000),
      }).catch((error) =>
        console.warn(`[slack escalate] confirm: ${describeError(error)}`),
      );
    });

  return Response.json({ response_action: "clear" });
}
