import "server-only";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { ticket_escalation } from "@/db/schemas/instance-schema";
import { describeError } from "./errors";
import { getTicket } from "./nephthys";
import { slack, slackEscape } from "./slack";
import { SlackMessageLink } from "./utils";
import type { InstanceRef } from "./viewer";

/** `warning`: saved, but the Slack post or ping didn't go out. */
export type EscalationResult =
  | { ok: true; ticketId: number; posted: boolean; warning?: string }
  | { ok: false; message: string };

export const NOTE_LIMIT = 500;

/** The Horus user behind a request, from a web session or a Slack ID. */
export type Escalator = { id: string; slack_id: string };

/**
 * Escalates a ticket on an instance. The caller has already checked that
 * `by` is a member of it. Shared by the dashboard and `/horus escalate`.
 */
export async function createEscalation({
  instance,
  by,
  ticketId,
  note,
  assigneeId,
}: {
  instance: InstanceRef;
  by: Escalator;
  ticketId: number;
  note: string;
  assigneeId?: string | null;
}): Promise<EscalationResult> {
  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0)
    return { ok: false, message: "That isn't a ticket ID." };

  // Only people on this instance can be picked, so the ping can't be aimed
  // at an arbitrary user.
  let assignee: { id: string; name: string; slack_id: string } | null = null;
  if (assigneeId) {
    const member = await db.query.member.findFirst({
      where: {
        organizationId: instance.organizationId,
        userId: String(assigneeId),
      },
      with: { user: { columns: { id: true, name: true, slack_id: true } } },
    });
    if (!member?.user)
      return { ok: false, message: "That person isn't on this instance." };
    assignee = member.user;
  }

  // Read the ticket from Nephthys instead of trusting the client, so an
  // escalation always points at a real ticket on this instance.
  let ticket: Awaited<ReturnType<typeof getTicket>>;
  try {
    ticket = await getTicket(instance.host, id);
  } catch {
    return { ok: false, message: `Couldn't find ticket #${id} in Nephthys.` };
  }
  if (ticket.status === "CLOSED")
    return { ok: false, message: `#${id} is already closed.` };

  const existing = await db.query.ticket_escalation.findFirst({
    where: {
      instanceId: instance.instanceId,
      ticketId: id,
      resolvedAt: { isNull: true },
    },
    columns: { id: true },
  });
  if (existing) return { ok: false, message: `#${id} is already escalated.` };

  const trimmedNote = String(note ?? "")
    .trim()
    .slice(0, NOTE_LIMIT);
  const escalationId = crypto.randomUUID();
  await db.insert(ticket_escalation).values({
    id: escalationId,
    instanceId: instance.instanceId,
    ticketId: id,
    messageTs: ticket.message_ts,
    title: ticket.title,
    note: trimmedNote || null,
    escalatedBy: by.id,
    assignedTo: assignee?.id ?? null,
  });
  revalidatePath(`/dashboard/${instance.slug}`);

  // Saved first: a Slack outage shouldn't lose the escalation itself.
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = instance.escalationChannel;
  if (!channel || !token) return { ok: true, ticketId: id, posted: false };

  const link = SlackMessageLink(
    instance.slackChannel,
    ticket.message_ts,
    false,
  ).trim();
  const title = slackEscape(ticket.title || `Ticket #${id}`);
  const lines = [
    `:rotating_light: *Escalated <${link}|#${id}: ${title}>*`,
    assignee
      ? `<@${assignee.slack_id}>, can you take this? Escalated by <@${by.slack_id}> from ${slackEscape(instance.name)}.`
      : `Escalated by <@${by.slack_id}> from ${slackEscape(instance.name)}.`,
  ];
  if (trimmedNote)
    lines.push(
      slackEscape(trimmedNote)
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n"),
    );

  try {
    const posted = await slack<{ ts: string; channel: string }>(
      "chat.postMessage",
      { channel, text: lines.join("\n"), unfurl_links: true },
      token,
      { post: true },
    );
    await db
      .update(ticket_escalation)
      .set({ slackChannel: posted.channel, slackTs: posted.ts })
      .where(eq(ticket_escalation.id, escalationId));
    return { ok: true, ticketId: id, posted: true };
  } catch (error) {
    console.warn(`[escalations] slack post failed: ${describeError(error)}`);
    return {
      ok: true,
      ticketId: id,
      posted: false,
      warning: `Saved, but the Slack post failed${assignee ? `, so ${assignee.name} wasn't pinged` : ""}. Is the bot in the escalation channel?`,
    };
  }
}
