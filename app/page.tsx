import { cache, Suspense } from "react";
import { Footer } from "@/components/footer";
import {
  InstanceCard,
  InstanceCardLogin,
  InstanceCardSkeleton,
} from "@/components/instance-card";
import Navbar from "@/components/navbar";
import { PageWrapper } from "@/components/page-template";
import { PosthogPrefsLoader } from "@/components/posthog-prefs-loader";
import { PageDescription, PageHeader } from "@/components/text-types";
import { unwrap } from "@/lib/errors";
import { GetInstances } from "./actions/instance";

export default async function Home() {
  return (
    <>
      <PosthogPrefsLoader />
      <Navbar />
      <PageWrapper variant="tight">
        <PageHeader breadcrumb="directory" title="Hacker help, made simple.">
          <PageDescription>
            Horus centralizes your support channels and gives you a unified view
            of your support operations.
          </PageDescription>
        </PageHeader>
        <div className="grid lg:grid-cols-3 md:grid-cols-2 gap-4 py-7">
          <Suspense fallback={<InstanceGridFallback />}>
            <InstanceGrid />
          </Suspense>
          <InstanceCardLogin />
        </div>
        <Suspense>
          <div className="w-full border-2" />
          <div className="grid lg:grid-cols-3 md:grid-cols-2 gap-4 py-7">
            <InstanceGrid deprecated />
          </div>
        </Suspense>
      </PageWrapper>
      <Footer />
    </>
  );
}

// The stats cron runs every 15 minutes (Orchard job run-cron-15-min).
const STALE_AFTER_MINUTES = 45;

// Both grids read the same list; fetch it once per request.
const getDirectory = cache(GetInstances);

async function InstanceGrid({ deprecated = false }: { deprecated?: boolean }) {
  const instances = unwrap(await getDirectory(), "instance directory");

  const total = (s: (typeof instances)[number]["stats"]) =>
    s ? s.openTickets + s.resolvedTickets + s.inProgressTickets : 0;
  const normalInstances = instances
    .filter((instance) => instance.deprecated === deprecated)
    .sort((a, b) => total(b.stats) - total(a.stats));

  // Older than a few missed runs means fetches are failing for this
  // instance, so say so instead of passing the numbers off as live.
  const now = Date.now();
  const staleMinutes = (updatedAt: string | null | undefined) => {
    if (!updatedAt) return null;
    const minutes = Math.floor((now - Date.parse(updatedAt)) / 60_000);
    return minutes > STALE_AFTER_MINUTES ? minutes : null;
  };
  return (
    <>
      {normalInstances?.map((instance) => (
        <InstanceCard
          key={instance.instanceId}
          name={instance.name}
          slug={instance.slug}
          stats={
            instance.stats && {
              open: instance.stats.openTickets,
              resolved: instance.stats.resolvedTickets,
              inProgress: instance.stats.inProgressTickets,
            }
          }
          staleMinutes={staleMinutes(instance.stats?.updatedAt)}
          imageUrl={instance.imageUrl}
          deprecated={instance.deprecated}
        />
      ))}
    </>
  );
}

function InstanceGridFallback() {
  return (
    <>
      {Array.from({ length: 6 }).map((_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: not worth it
        <InstanceCardSkeleton key={index} />
      ))}
    </>
  );
}
