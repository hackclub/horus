"use server";

import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { getCachetUser } from "@/lib/cachet";
import type { CachetUser } from "@/types/cachet";

export async function getCachetUsers(
  ids: (string | undefined)[],
): Promise<CachetUser[]> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) throw new Error("Unauthorized");

  // Dedupe and cap: this is a public endpoint that fans out to Cachet.
  const unique = [...new Set(ids.filter((id): id is string => !!id))].slice(
    0,
    100,
  );
  // A missing user just drops out; one miss shouldn't empty the whole list.
  const users = (await Promise.all(unique.map(getCachetUser))).filter(
    (user): user is CachetUser => !!user,
  );

  return users;
}
