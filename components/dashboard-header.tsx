"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { authClient } from "@/lib/auth-client";
import { cn, greet, OpenSlackLink, SlackChannelLink } from "@/lib/utils";
import { PageHeader } from "./text-types";
import { Button } from "./ui/button";

// Helpers keep Horus open beside Slack, so the queue refreshes itself instead
// of going stale on a second monitor.
const REFRESH_MS = 60_000;

export default function DashboardHeader({
  description,
  instanceName,
  slackChannel,
}: {
  description: React.ReactNode;
  instanceName: string;
  slackChannel: string | null;
}) {
  const { data: session } = authClient.useSession();
  const router = useRouter();
  const [greeting, setGreeting] = useState<string>("Hey there!");
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [refreshing, startRefresh] = useTransition();

  useEffect(() => {
    setGreeting(greet(session?.user?.name));
  }, [session]);

  useEffect(() => {
    setUpdatedAt(new Date());

    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      startRefresh(() => router.refresh());
      setUpdatedAt(new Date());
    };
    const interval = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router]);

  function openChannel() {
    if (!slackChannel) return;
    const deepLinking = session?.preferences?.isSlackDeeplinkingEnabled;
    OpenSlackLink(SlackChannelLink(slackChannel, deepLinking), deepLinking);
  }

  return (
    <PageHeader title={greeting} breadcrumb={instanceName} justifyBetween>
      {description}
      <div className="flex flex-row items-center gap-3">
        {updatedAt && (
          <button
            type="button"
            onClick={() => {
              startRefresh(() => router.refresh());
              setUpdatedAt(new Date());
            }}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            title="Refreshes every minute while this tab is visible"
          >
            <RefreshCw size={12} className={cn(refreshing && "animate-spin")} />
            Updated{" "}
            {updatedAt.toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </button>
        )}
        <Button
          size="lg"
          variant="default"
          onClick={openChannel}
          disabled={!slackChannel}
        >
          OPEN CHANNEL
          <ArrowUpRight size={16} />
        </Button>
      </div>
    </PageHeader>
  );
}
