"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { db } from "@/db";
import { ticket_escalation } from "@/db/schemas/instance-schema";
import { auth } from "@/lib/auth";
import { describeError } from "@/lib/errors";
import { getTicket } from "@/lib/nephthys";
import { slack, slackEscape } from "@/lib/slack";
import { SlackMessageLink } from "@/lib/utils";
import { getInstanceBySlug } from "@/lib/viewer";

/** `warning`: saved, but the Slack post or ping didn't go out. */
type Result = { ok: true; warning?: string } | { ok: false; message: string };

const NOTE_LIMIT = 500;

// Members only: escalations are how a helper hands a ticket up a tier, and
// the note may describe the user's problem.
async function requireMember(slug: string) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const instance = await getInstanceBySlug(String(slug));
  if (!instance) return null;
  const member = await db.query.member.findFirst({
    where: { organizationId: instance.organizationId, userId: session.user.id },
    columns: { id: true },
  });
  return member ? { instance, user: session.user } : null;
}

export async function escalateTicket(
  slug: string,
  ticketId: number,
  note: string,
  assigneeId?: string | null,
): Promise<Result> {
  const ctx = await requireMember(slug);
  if (!ctx) return { ok: false, message: "Only members can escalate." };
  const { instance } = ctx;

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
    return { ok: false, message: "Couldn't find that ticket in Nephthys." };
  }
  if (ticket.status === "CLOSED")
    return { ok: false, message: "That ticket is already closed." };

  const existing = await db.query.ticket_escalation.findFirst({
    where: {
      instanceId: instance.instanceId,
      ticketId: id,
      resolvedAt: { isNull: true },
    },
    columns: { id: true },
  });
  if (existing) return { ok: false, message: "Already escalated." };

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
    escalatedBy: ctx.user.id,
    assignedTo: assignee?.id ?? null,
  });
  revalidatePath(`/dashboard/${instance.slug}`);

  // Saved first: a Slack outage shouldn't lose the escalation itself.
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = instance.escalationChannel;
  if (!channel || !token) return { ok: true };

  const link = SlackMessageLink(
    instance.slackChannel,
    ticket.message_ts,
    false,
  ).trim();
  const title = slackEscape(ticket.title || `Ticket #${id}`);
  const lines = [
    `:rotating_light: *Escalated <${link}|#${id}: ${title}>*`,
    assignee
      ? `<@${assignee.slack_id}>, can you take this? Escalated by <@${ctx.user.slack_id}> from ${slackEscape(instance.name)}.`
      : `Escalated by <@${ctx.user.slack_id}> from ${slackEscape(instance.name)}.`,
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
    return { ok: true };
  } catch (error) {
    console.warn(`[escalations] slack post failed: ${describeError(error)}`);
    return {
      ok: true,
      warning: `Saved, but the Slack post failed${assignee ? `, so ${assignee.name} wasn't pinged` : ""}. Is the bot in the escalation channel?`,
    };
  }
}

export async function resolveEscalation(
  slug: string,
  escalationId: string,
): Promise<Result> {
  const ctx = await requireMember(slug);
  if (!ctx) return { ok: false, message: "Only members can do that." };

  const [resolved] = await db
    .update(ticket_escalation)
    .set({ resolvedAt: new Date(), resolvedBy: ctx.user.id })
    .where(
      and(
        eq(ticket_escalation.id, String(escalationId)),
        // Scoped to the caller's instance: no resolving someone else's.
        eq(ticket_escalation.instanceId, ctx.instance.instanceId),
        isNull(ticket_escalation.resolvedAt),
      ),
    )
    .returning({
      slackChannel: ticket_escalation.slackChannel,
      slackTs: ticket_escalation.slackTs,
    });
  revalidatePath(`/dashboard/${ctx.instance.slug}`);

  // Close the loop in the escalation thread, so whoever was pinged knows.
  const token = process.env.SLACK_BOT_TOKEN;
  if (resolved?.slackChannel && resolved.slackTs && token) {
    try {
      await slack(
        "chat.postMessage",
        {
          channel: resolved.slackChannel,
          thread_ts: resolved.slackTs,
          text: `:white_check_mark: Resolved by <@${ctx.user.slack_id}>.`,
        },
        token,
        { post: true },
      );
    } catch (error) {
      console.warn(
        `[escalations] slack resolve reply failed: ${describeError(error)}`,
      );
    }
  }
  return { ok: true };
}
