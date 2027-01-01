"use client";

import {
  type Grid,
  useClientDataSource,
} from "@1771technologies/lytenyte-core";
import type { CellRendererParams } from "@1771technologies/lytenyte-core/types";
import { ArrowUpRight, Eye, MailWarning, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getCachetUsers } from "@/app/actions/cachet";
import { LyteNyte } from "@/components/lytenyte-core";
import { authClient } from "@/lib/auth-client";
import {
  categoryCounts,
  categoryLabel,
  idleDays,
  isNewTicket,
  ticketCategory,
  ticketDisplayTitle,
  ticketMatches,
  ticketStatus,
} from "@/lib/tickets";
import useWindowDimensions from "@/lib/use-window-dimensions";
import { cn, relativeTime, SlackMessageLink } from "@/lib/utils";
import type { CachetUser } from "@/types/cachet";
import type { Ticket } from "@/types/nephthys";
import { useTicketPeek } from "./ticket-peek";
import { QUEUE_PRESET_EVENT, type QueuePreset, useGroups } from "./triage";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader } from "./ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";

type Spec = Grid.GridSpec<Ticket>;

const minute = 60;
const hour = minute * 60;
const day = hour * 24;
const week = day * 7;

function OpenRandomTicket(
  tickets?: Ticket[],
  slackChannel?: string | null,
  deepLinking?: boolean,
) {
  if (!tickets || tickets.length === 0 || !slackChannel) return;
  const randomIndex = Math.floor(Math.random() * tickets.length);
  const ticketLink = SlackMessageLink(
    slackChannel,
    tickets[randomIndex].message_ts,
    deepLinking,
  );

  if (deepLinking) window.location.href = ticketLink;
  else window.open(ticketLink, "_blank");
}

function TicketTable({
  tickets,
  slackChannel,
  deepLinking,
  showStatus = true,
}: {
  tickets?: Ticket[];
  slackChannel?: string | null;
  deepLinking: boolean | undefined;
  /** The unclaimed queue is all "Waiting"; show the category there instead. */
  showStatus?: boolean;
}) {
  const ticketsData = useClientDataSource<Ticket>({
    data: tickets || [],
  });

  const windowSize = useWindowDimensions();
  const peek = useTicketPeek();

  const ticketsHeader: Grid.Column<Spec>[] = [
    {
      id: "id",
      name: "ID",
      width: 40,
      cellRenderer: IDCellRenderer,
    },
    {
      id: "title",
      name: "Title",
      width: windowSize.width > 720 ? 420 : 300,
      cellRenderer: ({ api, row }) => {
        if (!api.rowIsLeaf(row) || !row.data) return;
        const ticket = row.data;
        const title = ticketDisplayTitle(ticket);
        return (
          <span className="flex flex-row items-center gap-1 min-w-0">
            {peek && (
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => peek.open(ticket)}
                aria-label={`Peek at ticket #${ticket.id}`}
                title="Peek"
              >
                <Eye />
              </Button>
            )}
            <a
              href={SlackMessageLink(
                slackChannel || "N/A",
                ticket.message_ts,
                deepLinking,
              )}
              rel="noopener noreferrer"
              target={!deepLinking ? "_blank" : "_self"}
              className="text-primary underline truncate"
              title={title}
            >
              {title}
            </a>
          </span>
        );
      },
    },
    showStatus
      ? {
          id: "status",
          name: "Status",
          width: 125,
          cellRenderer: StatusCellRenderer,
        }
      : {
          id: "category",
          name: "Category",
          width: 150,
          cellRenderer: CategoryCellRenderer,
        },
    {
      id: "opened_by",
      name: "Opened By",
      width: 250,
      cellRenderer: UserCellRenderer,
    },
    {
      id: "created_at",
      name: "Created",
      width: (tickets?.length || 0) < 12 ? 163 : 150, // Fits perfect in max width (needs fix for longer lists)
      cellRenderer: DateCellRenderer,
    },
  ];

  if (windowSize.width < 720) {
    // Removes annoying data
    ticketsHeader.splice(0, 1); // Remove ID
    ticketsHeader.splice(1, 1); // Remove status
  }
  return <LyteNyte columns={ticketsHeader} rowSource={ticketsData} />;
}

export function AssignedTicketsWidget({
  tickets,
  slackId,
  slackChannel,
}: {
  tickets?: Ticket[];
  slackId?: string;
  slackChannel?: string | null;
}) {
  const [staffs, setStaffs] = useState<CachetUser[]>([]);
  const [filterBy, setFilterBy] = useState<string>(slackId || "");
  const { data: session } = authClient.useSession();
  const assignedTickets = useMemo(() => {
    if (filterBy === "") return tickets || [];
    if (!filterBy) return [];
    return tickets?.filter(
      (ticket) => ticket.assigned_to?.slack_id === filterBy,
    );
  }, [filterBy, tickets]);

  const staffIds = useMemo(() => {
    const uniqueIds = new Set<string>();
    tickets?.forEach((ticket) => {
      if (ticket.assigned_to?.slack_id) {
        uniqueIds.add(ticket.assigned_to.slack_id);
      }
    });
    return Array.from(uniqueIds);
  }, [tickets]);

  useEffect(() => {
    if (!staffIds.length) return;
    getCachetUsers(staffIds).then(setStaffs);
    // Signed-in helpers stay filtered on themselves even with nothing
    // assigned, rather than silently seeing someone else's tickets.
    if (!slackId) setFilterBy(staffIds[0]);
  }, [staffIds, slackId]);

  // const sortByOptions = [
  //   {
  //     label: "Created",
  //     value: "created_at",
  //   },
  // ];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div className="flex flex-row items-center gap-1.5">
          <h1 className="text-lg">Assigned to </h1>
          <Select
            value={filterBy}
            onValueChange={(value) => setFilterBy(value || "")}
          >
            <SelectTrigger>
              {filterBy !== "" && (
                <Avatar className="size-4">
                  <AvatarImage
                    src={`https://cachet.hackclub.com/users/${filterBy}/r`}
                  />
                  <AvatarFallback>
                    {staffs
                      .find((user) => user.userId === filterBy)
                      ?.displayName?.charAt(0) || "?"}
                  </AvatarFallback>
                </Avatar>
              )}
              {staffs.find((user) => user.userId === filterBy)?.displayName ||
                "Anyone"}
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="">Anyone</SelectItem>
              {staffs.map((user) => (
                <SelectItem key={user.userId} value={user.userId}>
                  <Avatar className="size-4">
                    <AvatarImage src={user.imageUrl} />
                    <AvatarFallback>
                      {user.displayName.charAt(0)}
                    </AvatarFallback>
                  </Avatar>{" "}
                  {user.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Badge variant="default">
            {assignedTickets?.length || 0} Tickets
          </Badge>
        </div>
      </CardHeader>
      {/* ph-no-capture: rows can carry Slack message text (see ticket-peek) */}
      <CardContent className="h-125 ph-no-capture">
        <TicketTable
          tickets={assignedTickets}
          slackChannel={slackChannel}
          deepLinking={session?.preferences?.isSlackDeeplinkingEnabled}
        />
      </CardContent>
    </Card>
  );
}

export function TicketsWidget({
  tickets,
  slackChannel,
  unassigned = false,
  slug,
}: {
  tickets?: Ticket[];
  slackChannel?: string | null;
  unassigned?: boolean;
  slug?: string;
}) {
  const { data: session } = authClient.useSession();
  const [sortBy, setSortBy] = useState<string>("created_at");
  const [query, setQuery] = useState("");
  const [preset, setPreset] = useState<QueuePreset>("all");
  const [groups, setGroups] = useGroups(slug);
  const unassignedTickets = useMemo(
    () =>
      (unassigned
        ? tickets?.filter((ticket) => !ticket.assigned_to)
        : tickets) || [],
    [tickets, unassigned],
  );

  // The triage strip above asks for "new" / "over a week" views.
  useEffect(() => {
    const onPreset = (e: Event) => setPreset((e as CustomEvent).detail);
    window.addEventListener(QUEUE_PRESET_EVENT, onPreset);
    return () => window.removeEventListener(QUEUE_PRESET_EVENT, onPreset);
  }, []);

  const categories = useMemo(
    () => categoryCounts(unassignedTickets),
    [unassignedTickets],
  );
  // Groups saved for categories this queue no longer has don't filter.
  const activeGroups = groups.filter((g) => categories.some(([c]) => c === g));

  const sortByOptions = [
    {
      label: "Author",
      value: "author",
    },
    {
      label: "Created",
      value: "created_at",
    },
  ];

  const filteredTickets = useMemo(() => {
    // Copy first: sort() is in place and these arrays come from props.
    // Only presets need the clock; the default view stays prerenderable.
    const now = preset === "all" ? 0 : Date.now();
    const matching = unassignedTickets.filter(
      (ticket) =>
        ticketMatches(ticket, query) &&
        (preset === "all" ||
          (preset === "new"
            ? isNewTicket(ticket, now)
            : idleDays(ticket, now) > 7)) &&
        (activeGroups.length === 0 ||
          activeGroups.includes(ticketCategory(ticket) ?? "")),
    );
    switch (sortBy) {
      case "created_at":
        return matching.sort(
          (a, b) =>
            new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
        );
      case "author": {
        const counts = new Map<string, number>();
        for (const t of matching) {
          const author = t.opened_by?.username || "";
          counts.set(author, (counts.get(author) || 0) + 1);
        }
        return matching.sort((a, b) => {
          const aAuthor = a.opened_by?.username || "";
          const bAuthor = b.opened_by?.username || "";

          return (
            // Busiest author first, then name, then newest within the group
            (counts.get(bAuthor) || 0) - (counts.get(aAuthor) || 0) ||
            aAuthor.localeCompare(bAuthor) ||
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          );
        });
      }
      case "status":
        return matching.sort((a, b) => a.status.localeCompare(b.status));
      default:
        return matching;
    }
  }, [unassignedTickets, sortBy, query, preset, activeGroups]);
  const narrowed = filteredTickets.length !== unassignedTickets.length;

  return (
    <Card id="queue" className="scroll-mt-4">
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <h1 className="text-lg">
            {unassigned ? "Unclaimed queue" : "Ticket queue"}
          </h1>
          <div className="flex flex-row flex-wrap gap-2 mt-2">
            <Button
              onClick={() =>
                OpenRandomTicket(
                  filteredTickets,
                  slackChannel,
                  session?.preferences?.isSlackDeeplinkingEnabled,
                )
              }
              variant={"outline"}
            >
              Open random
              <ArrowUpRight />
            </Button>
            <InputGroup className="w-56">
              <InputGroupInput
                type="search"
                placeholder="Search tickets"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search tickets"
              />
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
            </InputGroup>
          </div>
        </div>
        <div className="text-right space-y-2 pt-1">
          <Badge
            variant={unassignedTickets.length > 50 ? "destructive" : "default"}
          >
            {narrowed
              ? `${filteredTickets.length} of ${unassignedTickets.length}`
              : unassignedTickets.length}{" "}
            Tickets
          </Badge>
          <Select
            value={sortBy}
            onValueChange={(value) => setSortBy(value || "created_at")}
          >
            <SelectTrigger>
              <SelectValue placeholder="Sort by">
                {sortByOptions.find((o) => o.value.includes(sortBy))?.label ||
                  "Sort by"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {sortByOptions.map((option) => {
                return (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      {(categories.length > 0 || preset !== "all") && (
        <CardContent className="flex flex-col gap-2">
          {preset !== "all" && (
            <div>
              <Chip active onClick={() => setPreset("all")}>
                {preset === "new" ? "New today" : "Waiting over a week"}
                <X size={12} />
              </Chip>
            </div>
          )}
          {categories.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground mr-1">
                Your groups
              </span>
              <Chip
                active={activeGroups.length === 0}
                onClick={() => setGroups([])}
              >
                All
              </Chip>
              {categories.map(([category, count]) => (
                <Chip
                  key={category}
                  active={activeGroups.includes(category)}
                  onClick={() =>
                    setGroups(
                      activeGroups.includes(category)
                        ? activeGroups.filter((g) => g !== category)
                        : [...activeGroups, category],
                    )
                  }
                >
                  {categoryLabel(category)}
                  <span className="tabular-nums opacity-70">{count}</span>
                </Chip>
              ))}
            </div>
          )}
        </CardContent>
      )}
      {/* ph-no-capture: rows can carry Slack message text (see ticket-peek) */}
      <CardContent className="h-125 ph-no-capture">
        <TicketTable
          tickets={filteredTickets}
          slackChannel={slackChannel}
          deepLinking={session?.preferences?.isSlackDeeplinkingEnabled}
          showStatus={!unassigned}
        />
      </CardContent>
    </Card>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 border px-2.5 py-1 text-xs",
        active
          ? "border-primary bg-primary/10 text-primary"
          : "text-muted-foreground hover:text-foreground hover:border-foreground/30",
      )}
    >
      {children}
    </button>
  );
}

function CategoryCellRenderer({ api, row }: CellRendererParams<Spec>) {
  if (!api.rowIsLeaf(row) || !row.data) return;
  const category = ticketCategory(row.data);
  return category ? (
    <Badge variant="outline">{categoryLabel(category)}</Badge>
  ) : (
    <span className="text-muted-foreground">–</span>
  );
}

function IDCellRenderer({ api, row }: CellRendererParams<Spec>) {
  if (!api.rowIsLeaf(row) || !row.data) return;

  return `#${row.data.id}`;
}

function StatusCellRenderer({ api, row }: CellRendererParams<Spec>) {
  if (!api.rowIsLeaf(row) || !row.data) return;

  const status = ticketStatus(row.data.status);

  return (
    <Badge variant={status?.variant || "default"}>
      {status?.text || row.data.status}
    </Badge>
  );
}

function UserCellRenderer({ api, row }: CellRendererParams<Spec>) {
  if (!api.rowIsLeaf(row) || !row.data) return;

  return (
    <span className="flex flex-row justify-center items-center gap-2">
      <Avatar size={"sm"}>
        <AvatarImage
          src={`https://cachet.hackclub.com/users/${row.data.opened_by?.slack_id}/r`}
        />
        <AvatarFallback>
          {row.data.opened_by?.username?.charAt(0)}
        </AvatarFallback>
      </Avatar>
      {row.data.opened_by?.username}
    </span>
  );
}

function DateCellRenderer({ api, row }: CellRendererParams<Spec>) {
  if (!api.rowIsLeaf(row) || !row.data) return;

  const date = new Date(row.data.created_at);
  const delta = Math.round((Date.now() - +date) / 1000);
  const since = relativeTime(delta);

  return (
    <span
      className={cn(
        delta < 2 * day
          ? "text-primary"
          : delta > week
            ? "text-destructive"
            : "text-orange-400",
        "flex flex-row justify-center items-center gap-1",
      )}
    >
      {delta > week && <MailWarning size={16} className="text-destructive" />}
      {since}
    </span>
  );
}
