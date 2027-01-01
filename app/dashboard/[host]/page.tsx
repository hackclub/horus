import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import {
  fetchNephthysStats,
  fetchNephthysTicketsTTR,
} from "@/app/actions/nephthys";
import ErrorFallback from "@/app/error-boundary";
import DashboardHeader from "@/components/dashboard-header";
import { Footer } from "@/components/footer";
import { HelperLeaderboardWidget } from "@/components/helper-leaderboard";
import Navbar from "@/components/navbar";
import { PageWrapper } from "@/components/page-template";
import { QueueBriefWidget } from "@/components/queue-brief";
import { StatusChartWidget } from "@/components/status-chart-widget";
import { SurveyWidget } from "@/components/survey-widget";
import { PageDescription, PageDescriptionAuth } from "@/components/text-types";
import { TicketAgeChartWidget } from "@/components/ticket-age-chart-widget";
import { TicketPeekProvider } from "@/components/ticket-peek";
import {
  AssignedTicketsWidget,
  TicketsWidget,
} from "@/components/ticket-table";
import { TicketWidget } from "@/components/ticket-widget";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { auth } from "@/lib/auth";
import { isErrorResponse, unwrap } from "@/lib/errors";
import { hasAiKey } from "@/lib/user-keys";
import { getInstanceBySlug, loadViewerTickets } from "@/lib/viewer";
import type {
  CachetEnrichedStats,
  TicketTTR,
  Ticket as TicketType,
} from "@/types/nephthys";

// Header, queue and stats all need the instance, and the first two the
// viewer's tickets. cache() makes each of these run once per request instead
// of once per section (Next doesn't dedupe fetches that carry a signal).
const instanceFor = cache(getInstanceBySlug);

const viewerDataFor = cache(async (slug: string) => {
  const instance = await instanceFor(slug);
  // Unknown slugs are mostly bots probing /dashboard/env.js and friends: a
  // 404, not an error in the logs.
  if (!instance) notFound();
  const session = await auth.api.getSession({ headers: await headers() });
  const [ticketsResult, aiEnabled] = await Promise.all([
    loadViewerTickets(instance, session?.user?.id, {
      status: "OPEN,IN_PROGRESS",
    }),
    session ? hasAiKey(session.user.id) : false,
  ]);
  return { instance, session, ticketsResult, aiEnabled };
});

// A helper with several instances open needs to tell the tabs apart.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ host: string }>;
}): Promise<Metadata> {
  const { host } = await params;
  const instance = await instanceFor(host);
  return { title: instance?.name ?? host };
}

export default async function Dashboard({
  params,
}: {
  params: Promise<{ host: string }>;
}) {
  return (
    <>
      <Navbar />
      <ErrorFallback title={"ERR"}>
        <PageWrapper variant="tight">
          <Suspense>
            <HeaderSection params={params} />
          </Suspense>

          <Suspense fallback={<TicketsSectionFallback />}>
            <TicketsSection params={params} />
          </Suspense>

          <div className="grid lg:grid-cols-3 md:grid-cols-2 gap-4 py-2">
            <Suspense
              fallback={
                <>
                  <WidgetSkeleton title="Time-to-resolution" />
                  <WidgetSkeleton title="Status breakdown" />
                  <WidgetSkeleton title="Helper leaderboard" />
                </>
              }
            >
              <StatsSection params={params} />
            </Suspense>
          </div>
        </PageWrapper>
      </ErrorFallback>
      <Footer />
    </>
  );
}

async function HeaderSection({
  params,
}: {
  params: Promise<{ host: string }>;
}) {
  const { host } = await params;
  const instance = await instanceFor(host);
  return (
    <DashboardHeader
      instanceName={instance?.name ?? host}
      slackChannel={instance?.slackChannel ?? null}
      description={
        <Suspense fallback={<PageDescription>Loading...</PageDescription>}>
          <StatsPageDescription params={params} />
        </Suspense>
      }
    />
  );
}

async function StatsPageDescription({
  params,
}: {
  params: Promise<{ host: string }>;
}) {
  const { host: selectedHost } = await params;
  const { session, ticketsResult } = await viewerDataFor(selectedHost);
  if (isErrorResponse(ticketsResult)) {
    return (
      <PageDescriptionAuth
        signedOutText="Sign in to see claimed tickets and more!"
        signedInText="Unable to load ticket stats."
      />
    );
  }

  const nephthysStats = { assigned: 0, unclaimed: 0, inProgress: 0 };
  const slackId = session?.user?.slack_id;
  for (const ticket of ticketsResult.tickets) {
    if (!ticket.assigned_to) nephthysStats.unclaimed++;
    else if (slackId && ticket.assigned_to.slack_id === slackId)
      nephthysStats.assigned++;
    else if (ticket.status === "IN_PROGRESS") nephthysStats.inProgress++;
  }

  return (
    <PageDescriptionAuth
      signedOutText="Sign in to see claimed tickets and more!"
      signedInText={`${nephthysStats.assigned} assigned to you · ${nephthysStats.unclaimed} unclaimed in the queue · ${nephthysStats.inProgress} in progress.`}
    />
  );
}

async function TicketsSection({
  params,
}: {
  params: Promise<{ host: string }>;
}) {
  const { host: selectedHost } = await params;
  const { instance, session, ticketsResult, aiEnabled } =
    await viewerDataFor(selectedHost);
  const { host: hostname, slackChannel } = instance;

  // For members, with the instance's Nephthys key this includes message
  // text, fetched uncached and only ever rendered for them.
  const { tickets, access, canManageKey } = unwrap(
    ticketsResult,
    `tickets for ${hostname}`,
  );
  const slackId = session?.user?.slack_id;

  const lowTraffic =
    session?.preferences?.lowTrafficHosts?.includes(selectedHost) ?? false;

  // Low traffic instances have a short enough queue to show it whole, up top.
  const queue = (
    <TicketsWidget
      tickets={tickets}
      slackChannel={slackChannel}
      unassigned={!lowTraffic}
    />
  );

  const oldest = (list: TicketType[]) =>
    list.reduce<TicketType | null>(
      (o, t) => (!o || t.created_at < o.created_at ? t : o),
      null,
    );
  // Unanswered = nobody has claimed it yet.
  const oldestTicket = oldest(tickets.filter((t) => !t.assigned_to));
  // Check up: the claim of yours that has been sitting longest.
  const checkupTicket = slackId
    ? oldest(tickets.filter((t) => t.assigned_to?.slack_id === slackId))
    : null;

  return (
    <TicketPeekProvider
      viewer={{
        slug: instance.slug,
        instanceName: instance.name,
        slackChannel,
        access,
        canManageKey,
        aiEnabled,
      }}
    >
      <div className="grid lg:grid-cols-3 md:grid-cols-2 grid-cols-1 gap-4 py-2 min-h-66">
        <TicketWidget
          slackChannel={slackChannel}
          ticket={oldestTicket}
          ticketWidgetType={"oldest"}
        />
        <TicketWidget
          slackChannel={slackChannel}
          ticket={checkupTicket}
          ticketWidgetType={"checkup"}
        />
        <SurveyWidget />
      </div>

      <div className="grid lg:grid-cols-3 md:grid-cols-2 gap-4 py-2">
        <div className="col-span-3 flex flex-col gap-4">
          {session?.user && aiEnabled && (
            <QueueBriefWidget
              slug={instance.slug}
              slackChannel={slackChannel}
              tickets={tickets}
            />
          )}
          {lowTraffic && queue}
          {session?.user && (
            <AssignedTicketsWidget
              slackId={slackId}
              tickets={tickets}
              slackChannel={slackChannel}
            />
          )}
          {!lowTraffic && queue}
        </div>
      </div>
    </TicketPeekProvider>
  );
}

function TicketsSectionFallback() {
  return (
    <>
      <div className="grid lg:grid-cols-3 md:grid-cols-2 grid-cols-1 gap-4 py-2 min-h-66">
        <TicketWidget ticketWidgetType={"oldest"} isLoading />
        <TicketWidget ticketWidgetType={"checkup"} isLoading />
        <SurveyWidget />
      </div>

      <div className="grid lg:grid-cols-3 md:grid-cols-2 gap-4 py-2">
        <div className="col-span-3 flex flex-col gap-4">
          <AssignedTicketsWidget />
          <TicketsWidget unassigned={true} />
        </div>
      </div>
    </>
  );
}

async function StatsSection({ params }: { params: Promise<{ host: string }> }) {
  const { host: selectedHost } = await params;
  const instance = await instanceFor(selectedHost);
  if (!instance) return <StatsWidgets />;

  const [ticketsTTR, stats] = await Promise.all([
    fetchNephthysTicketsTTR(instance.host),
    fetchNephthysStats(instance.host),
  ]);

  // A slow or failing stats call degrades these widgets instead of throwing
  // and taking the ticket queue down with it.
  return (
    <StatsWidgets
      ticketsTTR={isErrorResponse(ticketsTTR) ? undefined : ticketsTTR}
      stats={isErrorResponse(stats) ? undefined : stats}
    />
  );
}

function StatsWidgets({
  ticketsTTR,
  stats,
}: {
  ticketsTTR?: TicketTTR;
  stats?: CachetEnrichedStats;
}) {
  return (
    <>
      {ticketsTTR ? (
        <TicketAgeChartWidget ticketsTTR={ticketsTTR} />
      ) : (
        <UnavailableWidget title="Time-to-resolution" />
      )}
      {stats ? (
        <>
          <StatusChartWidget
            openCount={stats.all_time?.tickets_open || 0}
            inProgressCount={stats.all_time?.tickets_in_progress || 0}
            closedCount={stats.all_time?.tickets_closed || 0}
          />
          <HelperLeaderboardWidget
            helperData={stats.all_time?.helpers_leaderboard || []}
          />
        </>
      ) : (
        <>
          <UnavailableWidget title="Status breakdown" />
          <UnavailableWidget title="Helper leaderboard" />
        </>
      )}
    </>
  );
}

function WidgetSkeleton({ title }: { title: string }) {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-lg">{title}</h1>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-4 w-2/3 mx-auto" />
      </CardContent>
    </Card>
  );
}

function UnavailableWidget({ title }: { title: string }) {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-lg">{title}</h1>
      </CardHeader>
      <CardContent className="my-auto">
        <p className="text-muted-foreground text-center">
          Nephthys didn't answer in time. Try again in a minute.
        </p>
      </CardContent>
    </Card>
  );
}
