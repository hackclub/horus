import type { Ticket } from "@/types/nephthys";

/** Nephthys' placeholder when its AI couldn't title a ticket. */
export const UNTITLED_TICKET = "No title provided by AI.";

const TITLE_FROM_DESCRIPTION_LIMIT = 90;

/**
 * What to call a ticket in the UI. Nephthys suggests falling back to the
 * description (if we have it) or the ID when its AI had no title.
 */
export function ticketDisplayTitle(
  ticket: Pick<Ticket, "id" | "title" | "description">,
): string {
  const title = ticket.title?.trim();
  if (title && title !== UNTITLED_TICKET) return title;

  const description = ticket.description
    ? slackToPlainText(ticket.description).replace(/\s+/g, " ").trim()
    : "";
  if (description) {
    return description.length > TITLE_FROM_DESCRIPTION_LIMIT
      ? `${description.slice(0, TITLE_FROM_DESCRIPTION_LIMIT).trimEnd()}…`
      : description;
  }

  return `Ticket #${ticket.id}`;
}

/** Strip Slack mrkdwn control sequences so text reads cleanly on one line. */
export function slackToPlainText(text: string): string {
  return (
    text
      .replace(/<#[A-Z0-9]+\|([^<>]+)>/g, "#$1")
      .replace(/<@[A-Z0-9]+\|([^<>]+)>/g, "@$1")
      .replace(/<[^<>|]+\|([^<>]+)>/g, "$1")
      .replace(/<@([A-Z0-9]+)>/g, "@$1")
      .replace(/<#([A-Z0-9]+)>/g, "#$1")
      .replace(/<!(here|channel|everyone)>/g, "@$1")
      .replace(/<([^<>]+)>/g, "$1")
      // *bold*, _italic_, ~strike~ and `code` markers
      .replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, "$1")
      .replace(/(?<![\w_])_([^_\n]+)_(?![\w_])/g, "$1")
      .replace(/(?<![\w~])~([^~\n]+)~(?![\w~])/g, "$1")
      .replace(/`{1,3}/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
  );
}

/**
 * Ticket status vocabulary from DESIGN.md's three-state rule: red is
 * waiting, orange is in progress, emerald is resolved.
 */
export const TICKET_STATUS = {
  OPEN: { text: "Waiting", variant: "destructive" },
  IN_PROGRESS: { text: "In Progress", variant: "orange" },
  CLOSED: { text: "Closed", variant: "default" },
} as const;

export function ticketStatus(status: string) {
  return TICKET_STATUS[status as keyof typeof TICKET_STATUS] ?? null;
}

/** Case-insensitive match against what a helper would search a queue by. */
export function ticketMatches(ticket: Ticket, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const id = q.replace(/^#/, "");
  if (/^\d+$/.test(id) && String(ticket.id).startsWith(id)) return true;
  return [
    ticket.title,
    ticket.description,
    ticket.opened_by?.username,
    ticket.assigned_to?.username,
    ticket.category_tag,
    ...(ticket.team_tags ?? []),
  ].some((field) => field?.toLowerCase().includes(q));
}

export function ticketAgeMs(ticket: Pick<Ticket, "created_at">): number {
  return Date.now() - new Date(ticket.created_at).getTime();
}

const DAY_MS = 86_400_000;

/** A claim with no update for this long needs a bump: nobody should wait longer. */
export const STALE_CLAIM_DAYS = 7;
/** Unclaimed tickets opened within this window count as "new". */
export const NEW_TICKET_HOURS = 24;

/** When the ticket last moved: its latest Slack reply, or when it was opened. */
export function lastTouchMs(ticket: Pick<Ticket, "created_at" | "activity">) {
  return new Date(ticket.activity?.at ?? ticket.created_at).getTime();
}

export function idleDays(
  ticket: Pick<Ticket, "created_at" | "activity">,
  now = Date.now(),
) {
  return (now - lastTouchMs(ticket)) / DAY_MS;
}

/**
 * Whose move it is. Unclaimed tickets are always on the helpers. For claims
 * we only know once Slack activity is synced; otherwise `unknown`.
 */
export function waitingOn(
  ticket: Pick<Ticket, "assigned_to" | "activity" | "status">,
): "helper" | "user" | "unknown" {
  if (ticket.status === "CLOSED") return "unknown";
  if (!ticket.assigned_to) return "helper";
  if (!ticket.activity) return "unknown";
  return ticket.activity.by === "helper" ? "user" : "helper";
}

/**
 * A claim needs a bump when it sat a week without any reply, or the person
 * who opened it answered and the helper hasn't for over a day.
 */
export function needsBump(
  ticket: Pick<Ticket, "assigned_to" | "activity" | "status" | "created_at">,
  now = Date.now(),
): boolean {
  if (!ticket.assigned_to || ticket.status === "CLOSED") return false;
  const idle = idleDays(ticket, now);
  if (idle > STALE_CLAIM_DAYS) return true;
  return ticket.activity?.by === "user" && idle > 1;
}

export function isNewTicket(
  ticket: Pick<Ticket, "assigned_to" | "created_at">,
  now = Date.now(),
) {
  return (
    !ticket.assigned_to &&
    now - new Date(ticket.created_at).getTime() < NEW_TICKET_HOURS * 3_600_000
  );
}

/** Category label for grouping; instances without categories return null. */
export function ticketCategory(ticket: Pick<Ticket, "category_tag">) {
  return ticket.category_tag?.trim() || null;
}

/** Category names and counts, busiest first. Empty when nothing is tagged. */
export function categoryCounts(tickets: Pick<Ticket, "category_tag">[]) {
  const counts = new Map<string, number>();
  for (const t of tickets) {
    const c = ticketCategory(t);
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** "support_request" -> "Support request" */
export function categoryLabel(category: string) {
  const s = category.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
