"use server";

import { headers } from "next/headers";
import { db } from "@/db";
import { auth } from "@/lib/auth";
import { redis } from "@/lib/redis";
import { userIsSuperAdmin } from "@/lib/utils";
import type { ErrorResponse } from "@/types/error";
import type { InstanceApiData, RedisInstanceStats } from "@/types/instances";

export async function GetInstances(input?: {
  onlyMemberInstances?: boolean;
  includePrivateInstances?: boolean;
}): Promise<InstanceApiData[] | ErrorResponse> {
  const { onlyMemberInstances = false, includePrivateInstances = false } =
    input || {};

  // Only allow super admin to view private instances. The public directory
  // needs no session, so don't pay for the lookup there.
  if (includePrivateInstances || onlyMemberInstances) {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session) return { error: "Unauthorized" };
    if (includePrivateInstances && !userIsSuperAdmin(session.user.role))
      return { error: "Forbidden" };
  }

  const data = await db.query.instance.findMany({
    with: {
      organization: true,
      nephthys_host: true,
    },
  });

  // Counts are decoration on top of the DB list: a Redis blip shouldn't 500
  // the whole directory.
  let redisStats: RedisInstanceStats = {};
  try {
    const redisStatsString = await redis.get("instanceStats");
    if (redisStatsString && typeof redisStatsString === "object") {
      // hopes and prayers right here
      redisStats = redisStatsString as RedisInstanceStats;
    }
  } catch (error) {
    console.error("[instances] reading instanceStats from Redis failed", error);
  }

  const transformedData = data.map((instance) => {
    // "temporary"
    if (!instance.organization) {
      console.warn(
        `Instance ${instance.id} is missing organization data, skipping...`,
      );
      return null;
    }
    if (!instance.organization.slug) {
      console.warn(
        `Instance ${instance.id} is missing organization slug, skipping...`,
      );
      return null;
    }
    if (!instance.name) {
      console.warn(`Instance ${instance.id} is missing name, skipping...`);
      return null;
    }
    if (!instance.organizationId) {
      console.warn(
        `Instance ${instance.id} is missing organizationId, skipping...`,
      );
      return null;
    }

    return {
      instanceId: instance.id,
      organizationId: instance.organizationId,
      name: instance.name,
      // Missing counts stay null so the directory shows "—", not a fake 0.
      stats: redisStats[instance.id]
        ? {
            openTickets: redisStats[instance.id].openTickets,
            inProgressTickets: redisStats[instance.id].inProgressTickets,
            resolvedTickets: redisStats[instance.id].resolvedTickets,
            updatedAt: redisStats[instance.id].updatedAt ?? null,
          }
        : null,
      slug: instance.organization.slug,
      imageUrl: instance.organization?.logo || null,
      slackChannel: instance.nephthys_host?.slackChannel || null,
      nephthysHostname: instance.nephthys_host?.host || null,
      deprecated: instance.deprecated || false,
    };
  });

  if (onlyMemberInstances) {
    const orgs = await auth.api.listOrganizations({
      headers: await headers(),
    });

    if (!orgs || "error" in orgs) {
      return {
        error: "InternalError",
        message: "Failed to fetch user organizations",
      };
    }

    const orgIds = orgs.map((org) => org.id);
    return transformedData.filter(
      (v): v is NonNullable<typeof v> =>
        !!v && orgIds.includes(v.organizationId),
    );
  }

  return transformedData.filter((v): v is NonNullable<typeof v> => !!v);
}

export async function GetNephthysHostnameFromSlug(
  slug: string,
): Promise<{ host: string; slackChannel: string } | ErrorResponse> {
  const org = await db.query.organization.findFirst({
    where: { slug: slug.toLocaleLowerCase() },
    with: {
      instance: {
        with: {
          nephthys_host: true,
        },
      },
    },
  });

  if (!org || !org.instance || !org.instance.nephthys_host) {
    return {
      error: "SlugNotFound",
      message: `Couldn't find organization, nephthys hostname or instance (${org?.id || slug}) by slug`,
    };
  }

  return {
    host: org.instance.nephthys_host.host,
    slackChannel: org.instance.nephthys_host.slackChannel,
  };
}
