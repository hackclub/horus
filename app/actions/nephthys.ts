"use server";

import { cacheLife } from "next/cache";
import { toErrorResponse } from "@/lib/errors";
import {
  getStats,
  getTickets,
  getTicketsTTR,
  type NephthysTicketFilter,
} from "@/lib/nephthys";
import type { ErrorResponse } from "@/types/error";
import type { CachetEnrichedStats, Ticket, TicketTTR } from "@/types/nephthys";

// The cached functions throw on failure: a returned ErrorResponse would be
// cached and served like data, while a thrown error is never stored, so the
// next request retries. The exported wrappers turn the throw into a value.

async function cachedStats(nephthysHost: string) {
  "use cache";
  cacheLife("seconds");
  return getStats(nephthysHost);
}

async function cachedTicketsTTR(nephthysHost: string) {
  "use cache";
  cacheLife("minutes");
  return getTicketsTTR(nephthysHost);
}

export async function fetchNephthysStats(
  nephthysHost: string,
): Promise<CachetEnrichedStats | ErrorResponse> {
  try {
    return await cachedStats(nephthysHost);
  } catch (error) {
    return toErrorResponse(`nephthys stats (${nephthysHost})`, error);
  }
}

export async function fetchNephthysTickets(
  nephthysHost: string,
  filter?: NephthysTicketFilter,
  skipCache = false,
): Promise<ErrorResponse | Ticket[]> {
  try {
    return await getTickets(nephthysHost, filter, skipCache);
  } catch (error) {
    return toErrorResponse(`nephthys tickets (${nephthysHost})`, error);
  }
}

export async function fetchNephthysTicketsTTR(
  nephthysHost: string,
): Promise<ErrorResponse | TicketTTR> {
  try {
    return await cachedTicketsTTR(nephthysHost);
  } catch (error) {
    return toErrorResponse(`nephthys ticket TTR (${nephthysHost})`, error);
  }
}
