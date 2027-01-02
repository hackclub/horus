import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import {
  fetchNephthysStats,
  fetchNephthysTicketsTTR,
} from "@/app/actions/nephthys";
import ErrorFallback from "@/app/error-boundary";
import { AskHorusWidget } from "@/components/ask-horus";
import DashboardHeader from "@/components/dashboard-header";
import { Footer } from "@/components/footer";
import { HelperLeaderboardWidget } from "@/components/helper-leaderboard";
import Navbar from "@/components/navbar";
import { PageWrapper } from "@/components/page-template";
import { QueueBriefWidget } from "@/components/queue-brief";
import { StatusChartWidget } from "@/components/status-chart-widget";
import { PageDescription, PageDescriptionAuth } from "@/components/text-types";
import { TicketAgeChartWidget } from "@/components/ticket-age-chart-widget";
import { TicketPeekProvider } from "@/components/ticket-peek";
import {
  AssignedTicketsWidget,
  TicketsWidget,
} from "@/components/ticket-table";
import {
  ClaimsCard,
  EscalationsCard,
  PressureCard,
  TriageStrip,
} from "@/components/triage";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { auth } from "@/lib/auth";
import { isErrorResponse, unwrap } from "@/lib/errors";
import { readActivity, withActivity } from "@/lib/slack-activity";
import { hasAiKey } from "@/lib/user-keys";
import {
  getEscalationTargets,
  getInstanceBySlug,
  getOpenEscalations,
  loadViewerTickets,
} from "@/lib/viewer";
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
  const [ticketsResult, aiEnabled, activity] = await Promise.all([
    loadViewerTickets(instance, session?.user?.id, {
      status: "OPEN,IN_PROGRESS",
    }),
    session ? hasAiKey(session.user.id) : false,
    readActivity(instance.instanceId),
  ]);
  // Who replied last in each thread, synced from Slack by the cron.
  const withReplies = isErrorResponse(ticketsResult)
    ? ticketsResult
    : {
        ...ticketsResult,
        tickets: withActivity(ticketsResult.tickets, activity),
      };
  return {
    instance,
    session,
    ticketsResult: withReplies,
    aiEnabled,
    activitySyncedAt: activity?.syncedAt ?? null,
  };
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
  const { instance, session, ticketsResult, aiEnabled, activitySyncedAt } =
    await viewerDataFor(selectedHost);
  const { host: hostname, slackChannel } = instance;

  // For members, with the instance's Nephthys key this includes message
  // text, fetched uncached and only ever rendered for them.
  const { tickets, access, canManageKey } = unwrap(
    ticketsResult,
    `tickets for ${hostname}`,
  );
  const slackId = session?.user?.slack_id;
  const member = access !== "signed-out" && access !== "not-member";
  // Escalation notes are for the instance's own helpers only.
  const [escalations, escalationTargets] = member
    ? await Promise.all([
        openEscalations(instance.instanceId, tickets),
        // Picking someone only means something when there's a channel to
        // ping them in.
        instance.escalationChannel
          ? getEscalationTargets(instance.organizationId)
          : null,
      ])
    : [undefined, null];

  const lowTraffic =
    session?.preferences?.lowTrafficHosts?.includes(selectedHost) ?? false;
  // One clock for every age on the page (this section is per request).
  const now = Date.now();

  return (
    <TicketPeekProvider
      viewer={{
        slug: instance.slug,
        instanceName: instance.name,
        slackChannel,
        access,
        canManageKey,
        aiEnabled,
        escalationTargets,
      }}
    >
      {/* What needs me, in the order a helper scans: counts, my claims,
          what's handed up, then the queue itself. */}
      <TriageStrip
        now={now}
        tickets={tickets}
        slackId={slackId}
        escalations={escalations}
        activitySyncedAt={activitySyncedAt}
      />

      <div className="grid lg:grid-cols-3 grid-cols-1 gap-4 py-2">
        {slackId && (
          <ClaimsCard
            now={now}
            tickets={tickets}
            slackId={slackId}
            slackChannel={slackChannel}
          />
        )}
        <PressureCard
          now={now}
          tickets={tickets}
          slug={instance.slug}
          slackChannel={slackChannel}
          className={slackId ? undefined : "lg:col-span-3"}
        />
      </div>

      <div className="flex flex-col gap-4 py-2">
        {escalations && (
          <EscalationsCard
            now={now}
            escalations={escalations}
            slug={instance.slug}
            slackChannel={slackChannel}
          />
        )}
        {session?.user && aiEnabled && (
          <AskHorusWidget slug={instance.slug} tickets={tickets} />
        )}
        {session?.user && aiEnabled && (
          <QueueBriefWidget
            slug={instance.slug}
            slackChannel={slackChannel}
            tickets={tickets}
          />
        )}
        {/* Low traffic instances show the whole queue, claimed or not. */}
        <TicketsWidget
          tickets={tickets}
          slackChannel={slackChannel}
          unassigned={!lowTraffic}
          slug={instance.slug}
        />
        {session?.user && (
          <AssignedTicketsWidget
            slackId={slackId}
            tickets={tickets}
            slackChannel={slackChannel}
          />
        )}
      </div>
    </TicketPeekProvider>
  );
}

/** Open escalations whose ticket is still open; closed ones drop off. */
async function openEscalations(instanceId: string, tickets: TicketType[]) {
  const openIds = new Set(tickets.map((t) => t.id));
  return (await getOpenEscalations(instanceId)).filter((e) =>
    openIds.has(e.ticketId),
  );
}

function TicketsSectionFallback() {
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 py-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-32" />
        ))}
      </div>
      <div className="flex flex-col gap-4 py-2">
        <TicketsWidget unassigned={true} />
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
