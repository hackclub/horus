"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { db } from "@/db";
import { ticket_escalation } from "@/db/schemas/instance-schema";
import { auth } from "@/lib/auth";
import { getTicket } from "@/lib/nephthys";
import { getInstanceBySlug } from "@/lib/viewer";

type Result = { ok: true } | { ok: false; message: string };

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
  return member ? { instance, userId: session.user.id } : null;
}

export async function escalateTicket(
  slug: string,
  ticketId: number,
  note: string,
): Promise<Result> {
  const ctx = await requireMember(slug);
  if (!ctx) return { ok: false, message: "Only members can escalate." };

  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0)
    return { ok: false, message: "That isn't a ticket ID." };

  // Read the ticket from Nephthys instead of trusting the client, so an
  // escalation always points at a real ticket on this instance.
  let ticket: Awaited<ReturnType<typeof getTicket>>;
  try {
    ticket = await getTicket(ctx.instance.host, id);
  } catch {
    return { ok: false, message: "Couldn't find that ticket in Nephthys." };
  }
  if (ticket.status === "CLOSED")
    return { ok: false, message: "That ticket is already closed." };

  const existing = await db.query.ticket_escalation.findFirst({
    where: {
      instanceId: ctx.instance.instanceId,
      ticketId: id,
      resolvedAt: { isNull: true },
    },
    columns: { id: true },
  });
  if (existing) return { ok: false, message: "Already escalated." };

  await db.insert(ticket_escalation).values({
    id: crypto.randomUUID(),
    instanceId: ctx.instance.instanceId,
    ticketId: id,
    messageTs: ticket.message_ts,
    title: ticket.title,
    note:
      String(note ?? "")
        .trim()
        .slice(0, NOTE_LIMIT) || null,
    escalatedBy: ctx.userId,
  });
  revalidatePath(`/dashboard/${ctx.instance.slug}`);
  return { ok: true };
}

export async function resolveEscalation(
  slug: string,
  escalationId: string,
): Promise<Result> {
  const ctx = await requireMember(slug);
  if (!ctx) return { ok: false, message: "Only members can do that." };

  await db
    .update(ticket_escalation)
    .set({ resolvedAt: new Date(), resolvedBy: ctx.userId })
    .where(
      and(
        eq(ticket_escalation.id, String(escalationId)),
        // Scoped to the caller's instance: no resolving someone else's.
        eq(ticket_escalation.instanceId, ctx.instance.instanceId),
        isNull(ticket_escalation.resolvedAt),
      ),
    );
  revalidatePath(`/dashboard/${ctx.instance.slug}`);
  return { ok: true };
}
