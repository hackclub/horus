"use client";

import {
  ArrowUpRight,
  BellRing,
  Check,
  Eye,
  Flag,
  Hourglass,
  Inbox,
  Sparkles,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useTransition,
} from "react";
import { resolveEscalation } from "@/app/actions/escalations";
import { toast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";
import {
  categoryCounts,
  categoryLabel,
  idleDays,
  isNewTicket,
  needsBump,
  STALE_CLAIM_DAYS,
  ticketCategory,
  ticketDisplayTitle,
  waitingOn,
} from "@/lib/tickets";
import { cn, OpenSlackLink, SlackMessageLink } from "@/lib/utils";
import type { Escalation } from "@/lib/viewer";
import type { Ticket } from "@/types/nephthys";
import { useTicketPeek } from "./ticket-peek";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader } from "./ui/card";

/** Queue presets the strip can ask the queue to switch to. */
export type QueuePreset = "all" | "new" | "week";
export const QUEUE_PRESET_EVENT = "horus:queue-preset";

function showQueue(preset: QueuePreset) {
  window.dispatchEvent(new CustomEvent(QUEUE_PRESET_EVENT, { detail: preset }));
  document
    .getElementById("queue")
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const GROUPS_EVENT = "horus:groups";

/**
 * The categories a helper handles (HCB, hardware…), remembered per instance
 * in this browser and shared by every card on the page. Empty = everything.
 */
export function useGroups(slug?: string) {
  const key = `horus:groups:${slug ?? "default"}`;
  const [groups, setGroupsState] = useState<string[]>([]);
  useEffect(() => {
    const load = () => {
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (Array.isArray(saved))
          setGroupsState(saved.filter((g) => typeof g === "string"));
      } catch {}
    };
    load();
    window.addEventListener(GROUPS_EVENT, load);
    return () => window.removeEventListener(GROUPS_EVENT, load);
  }, [key]);
  const setGroups = useCallback(
    (next: string[]) => {
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {}
      setGroupsState(next);
      window.dispatchEvent(new Event(GROUPS_EVENT));
    },
    [key],
  );
  return [groups, setGroups] as const;
}

function scrollTo(id: string) {
  document
    .getElementById(id)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** "45m", "9h", "12d" */
export function shortAge(ms: number) {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

// ==================== what needs me ====================

export function TriageStrip({
  tickets,
  slackId,
  escalations,
  activitySyncedAt,
  now,
}: {
  /** Render time from the server, so server and client agree on ages. */
  now: number;
  tickets: Ticket[];
  slackId?: string;
  /** Undefined for non-members, who can't see escalations. */
  escalations?: Escalation[];
  activitySyncedAt: string | null;
}) {
  const unclaimed = tickets.filter((t) => !t.assigned_to);
  const fresh = unclaimed.filter((t) => isNewTicket(t, now)).length;
  const overWeek = unclaimed.filter((t) => idleDays(t, now) > 7).length;
  const mine = slackId
    ? tickets.filter((t) => t.assigned_to?.slack_id === slackId)
    : [];
  const myBumps = mine.filter((t) => needsBump(t, now)).length;

  return (
    <div className="py-2">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile
          icon={<Sparkles size={16} />}
          label="New today"
          value={fresh}
          hint="unclaimed, opened in the last 24h"
          tone={fresh > 0 ? "primary" : "muted"}
          onClick={() => showQueue("new")}
        />
        <Tile
          icon={<Hourglass size={16} />}
          label="Waiting over a week"
          value={overWeek}
          hint={`of ${unclaimed.length} unclaimed`}
          tone={overWeek > 0 ? "destructive" : "muted"}
          onClick={() => showQueue("week")}
        />
        {slackId ? (
          <Tile
            icon={<BellRing size={16} />}
            label="Your claims"
            value={mine.length}
            hint={
              myBumps > 0
                ? `${myBumps} need${myBumps === 1 ? "s" : ""} an update`
                : mine.length
                  ? "all up to date"
                  : "nothing claimed"
            }
            tone={myBumps > 0 ? "destructive" : "muted"}
            onClick={() => scrollTo("claims")}
          />
        ) : (
          <Tile
            icon={<BellRing size={16} />}
            label="Your claims"
            value="–"
            hint="sign in to see yours"
            tone="muted"
          />
        )}
        {escalations ? (
          <Tile
            icon={<Flag size={16} />}
            label="Escalated"
            value={escalations.length}
            hint={
              escalations.length
                ? "handed up, not resolved"
                : "nothing handed up"
            }
            tone={escalations.length > 0 ? "orange" : "muted"}
            onClick={
              escalations.length ? () => scrollTo("escalations") : undefined
            }
          />
        ) : (
          <Tile
            icon={<Inbox size={16} />}
            label="Unclaimed"
            value={unclaimed.length}
            hint="in the queue right now"
            tone="muted"
            onClick={() => showQueue("all")}
          />
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-2">
        {activitySyncedAt
          ? `Slack replies synced ${shortAge(now - Date.parse(activitySyncedAt))} ago.`
          : "Reply tracking is off, so claim ages count from when the ticket was opened."}
      </p>
    </div>
  );
}

function Tile({
  icon,
  label,
  value,
  hint,
  tone,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: number | string;
  hint: string;
  tone: "primary" | "destructive" | "orange" | "muted";
  onClick?: () => void;
}) {
  const color = {
    primary: "text-primary",
    destructive: "text-destructive",
    orange: "text-orange-400",
    muted: "text-foreground",
  }[tone];
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-xs font-medium tracking-widest text-muted-foreground uppercase">
        {icon}
        {label}
      </span>
      <span className={cn("text-4xl font-bold tabular-nums", color)}>
        {value}
      </span>
      <span className="text-sm text-muted-foreground">{hint}</span>
    </>
  );
  const className =
    "flex flex-col gap-1 text-left border bg-card p-4 ring-1 ring-foreground/5";
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className={cn(className, "cursor-pointer hover:border-primary/60")}
    >
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}

// ==================== where the pressure is ====================

/**
 * Unclaimed tickets per category with the longest wait in each, so a helper
 * sees at a glance where their groups stand. Instances without categories
 * get the oldest unclaimed tickets instead.
 */
export function PressureCard({
  tickets,
  slug,
  slackChannel,
  className,
  now,
}: {
  /** Render time from the server, so server and client agree on ages. */
  now: number;
  tickets: Ticket[];
  slug: string;
  slackChannel: string;
  className?: string;
}) {
  const [groups, setGroups] = useGroups(slug);
  const { data: session } = authClient.useSession();
  const deepLinking = session?.preferences?.isSlackDeeplinkingEnabled;
  const unclaimed = useMemo(
    () => tickets.filter((t) => !t.assigned_to),
    [tickets],
  );
  const categories = useMemo(() => {
    const oldest = new Map<string, number>();
    for (const t of unclaimed) {
      const c = ticketCategory(t);
      if (!c) continue;
      const created = Date.parse(t.created_at);
      if (created < (oldest.get(c) ?? Number.POSITIVE_INFINITY))
        oldest.set(c, created);
    }
    return categoryCounts(unclaimed).map(([c, count]) => ({
      category: c,
      count,
      oldest: oldest.get(c) ?? now,
      mine: groups.includes(c),
    }));
  }, [unclaimed, groups, now]);

  if (categories.length === 0) {
    const oldest = [...unclaimed]
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .slice(0, 5);
    return (
      <Card className={className}>
        <CardHeader>
          <h1 className="text-lg">Waiting longest</h1>
          <p className="text-sm text-muted-foreground">
            Oldest unclaimed tickets first.
          </p>
        </CardHeader>
        <CardContent className="ph-no-capture">
          {oldest.length === 0 ? (
            <p className="text-muted-foreground py-6 text-center">
              The queue is empty.
            </p>
          ) : (
            <ul className="flex flex-col divide-y -mx-2">
              {oldest.map((t) => (
                <li key={t.id}>
                  <a
                    href={SlackMessageLink(
                      slackChannel,
                      t.message_ts,
                      deepLinking,
                    )}
                    target={deepLinking ? "_self" : "_blank"}
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 px-2 py-2 hover:bg-muted/50"
                  >
                    <span
                      className={cn(
                        "w-10 shrink-0 font-bold tabular-nums",
                        now - Date.parse(t.created_at) > 7 * 86_400_000
                          ? "text-destructive"
                          : "text-orange-400",
                      )}
                    >
                      {shortAge(now - Date.parse(t.created_at))}
                    </span>
                    <span className="truncate">{ticketDisplayTitle(t)}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    );
  }

  const sorted = [...categories].sort(
    (a, b) => Number(b.mine) - Number(a.mine) || b.count - a.count,
  );
  const max = Math.max(...categories.map((c) => c.count));

  return (
    <Card className={className}>
      <CardHeader>
        <h1 className="text-lg">Queue by category</h1>
        <p className="text-sm text-muted-foreground">
          {groups.length
            ? "Your groups first. Click one to filter the queue."
            : "Click a category to filter the queue to it."}
        </p>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-1 max-h-96 overflow-y-auto -mx-2">
          {sorted.map((c) => {
            const wait = now - c.oldest;
            return (
              <li key={c.category}>
                <button
                  type="button"
                  onClick={() => {
                    setGroups([c.category]);
                    showQueue("all");
                  }}
                  className={cn(
                    "grid w-full grid-cols-[1fr_auto_auto] items-center gap-x-3 px-2 py-1.5 text-left hover:bg-muted/50",
                    c.mine && "bg-primary/5",
                  )}
                >
                  <span className="min-w-0">
                    <span
                      className={cn(
                        "block truncate text-sm",
                        c.mine && "text-primary font-medium",
                      )}
                    >
                      {categoryLabel(c.category)}
                    </span>
                    <span className="mt-1 block h-1 bg-muted">
                      <span
                        className={cn(
                          "block h-1",
                          c.mine ? "bg-primary" : "bg-muted-foreground/40",
                        )}
                        style={{ width: `${(c.count / max) * 100}%` }}
                      />
                    </span>
                  </span>
                  <span className="font-bold tabular-nums text-right">
                    {c.count}
                  </span>
                  <span
                    className={cn(
                      "w-12 text-right text-xs tabular-nums",
                      wait > 7 * 86_400_000
                        ? "text-destructive"
                        : wait > 2 * 86_400_000
                          ? "text-orange-400"
                          : "text-primary",
                    )}
                    title="Longest wait in this category"
                  >
                    {shortAge(wait)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

// ==================== claims ====================

function claimState(t: Ticket, now: number) {
  const idle = idleDays(t, now);
  const on = waitingOn(t);
  if (t.activity?.by === "user" && idle > 1)
    return {
      text: `user replied ${shortAge(now - Date.parse(t.activity.at))} ago`,
      bump: true,
    };
  if (idle > STALE_CLAIM_DAYS)
    return {
      text: t.activity
        ? `no reply in ${Math.floor(idle)}d`
        : `claimed ${Math.floor(idle)}d ago, no update tracked`,
      bump: true,
    };
  if (on === "user") return { text: "waiting on user", bump: false };
  if (t.activity?.by === "user")
    return { text: "user replied, your move", bump: false };
  return {
    text: `${shortAge(now - Date.parse(t.activity?.at ?? t.created_at))} since last update`,
    bump: false,
  };
}

export function ClaimsCard({
  tickets,
  slackId,
  slackChannel,
  now,
}: {
  /** Render time from the server, so server and client agree on ages. */
  now: number;
  tickets: Ticket[];
  slackId: string;
  slackChannel: string;
}) {
  const [scope, setScope] = useState<"mine" | "team">("mine");
  const rows = useMemo(() => {
    const claims = tickets.filter((t) =>
      scope === "mine"
        ? t.assigned_to?.slack_id === slackId
        : t.assigned_to && needsBump(t, now),
    );
    // Bumps first, then longest without an update.
    return claims.sort(
      (a, b) =>
        Number(needsBump(b, now)) - Number(needsBump(a, now)) ||
        idleDays(b, now) - idleDays(a, now),
    );
  }, [tickets, scope, slackId, now]);
  const teamBumps = useMemo(
    () => tickets.filter((t) => t.assigned_to && needsBump(t, now)).length,
    [tickets, now],
  );

  return (
    <Card id="claims" className="lg:col-span-2 scroll-mt-4">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <div>
          <h1 className="text-lg">
            {scope === "mine" ? "Your claims" : "Claims that need an update"}
          </h1>
          <p className="text-sm text-muted-foreground">
            Nobody should wait more than {STALE_CLAIM_DAYS} days for an update.
          </p>
        </div>
        <div className="flex border text-sm shrink-0">
          {(
            [
              ["mine", "Mine"],
              ["team", `Everyone (${teamBumps})`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={scope === value}
              onClick={() => setScope(value)}
              className={cn(
                "px-3 py-1.5",
                scope === value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="ph-no-capture">
        {rows.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center">
            {scope === "mine"
              ? "You have no open claims. Grab something from the queue below."
              : "Every claim has had an update this week. Nice."}
          </p>
        ) : (
          <ul className="flex flex-col divide-y max-h-96 overflow-y-auto -mx-2">
            {rows.map((t) => (
              <ClaimRow
                key={t.id}
                ticket={t}
                now={now}
                slackChannel={slackChannel}
                showHelper={scope === "team"}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ClaimRow({
  ticket,
  now,
  slackChannel,
  showHelper,
}: {
  ticket: Ticket;
  now: number;
  slackChannel: string;
  showHelper: boolean;
}) {
  const peek = useTicketPeek();
  const { data: session } = authClient.useSession();
  const deepLinking = session?.preferences?.isSlackDeeplinkingEnabled;
  const state = claimState(ticket, now);
  const category = ticketCategory(ticket);

  return (
    <li className="flex items-center gap-3 px-2 py-2.5">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          state.bump ? "bg-destructive" : "bg-primary/60",
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="truncate" title={ticketDisplayTitle(ticket)}>
          {ticketDisplayTitle(ticket)}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span className="font-mono">#{ticket.id}</span>
          {category && <span>{categoryLabel(category)}</span>}
          {showHelper && ticket.assigned_to && (
            <span className="inline-flex items-center gap-1">
              <Avatar className="size-3.5">
                <AvatarImage
                  src={`https://cachet.hackclub.com/users/${ticket.assigned_to.slack_id}/r`}
                />
                <AvatarFallback>
                  {ticket.assigned_to.username?.charAt(0) ?? "?"}
                </AvatarFallback>
              </Avatar>
              {ticket.assigned_to.username}
            </span>
          )}
          <span className={cn(state.bump && "text-destructive font-medium")}>
            {state.text}
          </span>
        </p>
      </div>
      {peek && (
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={() => peek.open(ticket)}
          aria-label={`Peek at ticket #${ticket.id}`}
        >
          <Eye />
        </Button>
      )}
      <Button
        size="sm"
        variant={state.bump ? "default" : "outline"}
        onClick={() =>
          OpenSlackLink(
            SlackMessageLink(slackChannel, ticket.message_ts, deepLinking),
            deepLinking,
          )
        }
      >
        {state.bump ? "Bump" : "Open"}
        <ArrowUpRight />
      </Button>
    </li>
  );
}

// ==================== escalations ====================

export function EscalationsCard({
  escalations,
  slug,
  slackChannel,
  now,
}: {
  /** Render time from the server, so server and client agree on ages. */
  now: number;
  escalations: Escalation[];
  slug: string;
  slackChannel: string;
}) {
  const { data: session } = authClient.useSession();
  const deepLinking = session?.preferences?.isSlackDeeplinkingEnabled;
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  if (escalations.length === 0) return null;

  function resolve(id: string) {
    startTransition(async () => {
      const res = await resolveEscalation(slug, id);
      if (!res.ok)
        toast.add({ title: "Couldn't resolve", description: res.message });
      router.refresh();
    });
  }

  return (
    <Card id="escalations" className="scroll-mt-4 border-orange-400/40">
      <CardHeader>
        <h1 className="text-lg flex items-center gap-2">
          <Flag size={16} className="text-orange-400" /> Escalated
          <Badge variant="orange">{escalations.length}</Badge>
        </h1>
        <p className="text-sm text-muted-foreground">
          Handed up a tier. Mark them resolved once the next tier has answered.
          Closed tickets drop off on their own.
        </p>
      </CardHeader>
      <CardContent className="ph-no-capture">
        <ul className="flex flex-col divide-y -mx-2">
          {escalations.map((e) => {
            const age = now - Date.parse(e.createdAt);
            const old = age > STALE_CLAIM_DAYS * 86_400_000;
            return (
              <li key={e.id} className="flex items-center gap-3 px-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate">
                    {e.title || `Ticket #${e.ticketId}`}
                  </p>
                  <p className="text-xs text-muted-foreground flex flex-wrap gap-x-2">
                    <span className="font-mono">#{e.ticketId}</span>
                    <span className={cn(old && "text-destructive font-medium")}>
                      escalated {shortAge(age)} ago
                      {e.escalatedBy ? ` by ${e.escalatedBy}` : ""}
                    </span>
                    {e.assignedTo && (
                      <span>
                        for{" "}
                        <span className="text-foreground">{e.assignedTo}</span>
                      </span>
                    )}
                    {e.slack && (
                      <button
                        type="button"
                        className="underline underline-offset-2 hover:text-foreground"
                        onClick={() =>
                          e.slack &&
                          OpenSlackLink(
                            SlackMessageLink(
                              e.slack.channel,
                              e.slack.ts,
                              deepLinking,
                            ),
                            deepLinking,
                          )
                        }
                      >
                        escalation post
                      </button>
                    )}
                    {e.note && <span className="italic">“{e.note}”</span>}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => resolve(e.id)}
                >
                  <Check /> Resolved
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    OpenSlackLink(
                      SlackMessageLink(slackChannel, e.messageTs, deepLinking),
                      deepLinking,
                    )
                  }
                >
                  Open <ArrowUpRight />
                </Button>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
