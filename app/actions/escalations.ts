"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { db } from "@/db";
import { ticket_escalation } from "@/db/schemas/instance-schema";
import { auth } from "@/lib/auth";
import { describeError } from "@/lib/errors";
import { createEscalation } from "@/lib/escalations";
import { slack } from "@/lib/slack";
import { getInstanceBySlug } from "@/lib/viewer";

/** `warning`: saved, but the Slack post or ping didn't go out. */
type Result = { ok: true; warning?: string } | { ok: false; message: string };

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
  const res = await createEscalation({
    instance: ctx.instance,
    by: ctx.user,
    ticketId,
    note,
    assigneeId,
  });
  return res.ok ? { ok: true, warning: res.warning } : res;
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
