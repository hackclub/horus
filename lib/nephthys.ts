import type {
  CachetEnrichedStats,
  Stats,
  Ticket,
  TicketTTR,
  TimeDurations,
} from "@/types/nephthys";
import { getCachetUser } from "./cachet";
import { UpstreamError } from "./errors";

type FetchOptions = {
  revalidate?: number;
  timeoutMs?: number;
  /**
   * A viewer's Nephthys API key. Authenticated responses carry Slack message
   * content, so they are never written to the shared fetch cache.
   */
  apiKey?: string | null;
};

const DEFAULT_TIMEOUT_MS = 10_000;
const BODY_SNIPPET_LIMIT = 300;

/** Best-effort peek at an error response body, so a 4xx/5xx says why. */
async function readBodySnippet(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    if (!text) return "";
    return text.length > BODY_SNIPPET_LIMIT
      ? ` - body: ${text.slice(0, BODY_SNIPPET_LIMIT)}...`
      : ` - body: ${text}`;
  } catch {
    return "";
  }
}

export type NephthysTicketFilter = {
  status?: string;
  since?: string;
  after?: string;
  until?: string;
  before?: string;
};

// A bare hostname with an optional port. Anything else (paths, queries,
// credentials) could smuggle a request or a key somewhere unexpected.
const PLAIN_HOST =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/**
 * Normalizes a Nephthys host, or returns null when it isn't a public
 * hostname. Rejects IP literals and local names so a saved host can't point
 * the server at internal services.
 */
export function normalizeNephthysHost(host: unknown): string | null {
  if (typeof host !== "string") return null;
  const h = host.trim().toLowerCase();
  if (!PLAIN_HOST.test(h)) return null;
  const name = h.replace(/:\d+$/, "");
  if (!name.includes(".")) return null; // localhost, intranet names
  if (/^[\d.]+$/.test(name)) return null; // IPv4 literal
  if (name.endsWith(".localhost") || name.endsWith(".internal")) return null;
  return h;
}

export async function fetchNephthys<T>(
  path: string,
  host: string | null,
  options: FetchOptions = {},
): Promise<T> {
  if (!host) {
    throw new Error(`Missing required parameter: host (for ${path})`);
  }
  if (!normalizeNephthysHost(host)) {
    throw new Error(`Refusing to fetch from ${host}: not a public hostname`);
  }

  const url = `https://${host}${path}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let response: Response;

  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(options.apiKey
        ? {
            headers: {
              accept: "application/json",
              authorization: `Bearer ${options.apiKey}`,
            },
            cache: "no-store",
          }
        : {
            headers: { accept: "application/json" },
            next: { revalidate: options.revalidate ?? 10 },
          }),
    });
  } catch (error) {
    // AbortSignal.timeout rejects with a TimeoutError; anything else out of
    // fetch() is a TypeError whose real reason (ENOTFOUND, ECONNREFUSED, TLS
    // failure, …) is only reachable through `cause`.
    const timedOut =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");

    throw new UpstreamError(
      timedOut ? "timeout" : "network",
      url,
      timedOut
        ? `GET ${url} timed out after ${timeoutMs}ms`
        : `GET ${url} could not be reached`,
      { cause: error },
    );
  }

  if (!response.ok) {
    throw new UpstreamError(
      "http",
      url,
      `GET ${url} returned ${[response.status, response.statusText].join(" ").trim()}${await readBodySnippet(response)}`,
      { status: response.status },
    );
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    throw new UpstreamError(
      "parse",
      url,
      `GET ${url} returned a body that is not valid JSON`,
      { cause: error },
    );
  }
}

export async function getStats(
  host: string | null,
): Promise<CachetEnrichedStats> {
  if (!host) {
    throw new Error("Missing required parameter: host");
  }

  const rawStats = await fetchNephthys<Stats>("/api/stats_v2", host, {
    revalidate: 10,
  });

  const enrichedStats = {
    ...rawStats,
    all_time: {
      ...rawStats.all_time,
      helpers_leaderboard: await Promise.all(
        rawStats.all_time.helpers_leaderboard.map(async (helper) => {
          const cachetUser = await getCachetUser(helper.slack_id);
          return {
            ...helper,
            imageUrl: cachetUser?.imageUrl,
            displayName: cachetUser?.displayName,
          };
        }),
      ),
    },
  };

  return enrichedStats as CachetEnrichedStats;
}

/** Nephthys answers 401 when a request carries a key it doesn't know. */
export function isInvalidApiKeyError(error: unknown): boolean {
  return error instanceof UpstreamError && error.status === 401;
}

export async function getTickets(
  host: string,
  filter?: NephthysTicketFilter,
  skipCache = false,
  apiKey?: string | null,
): Promise<Ticket[]> {
  if (!host) {
    throw new Error("Missing required parameter: host");
  }

  const params = new URLSearchParams();
  if (filter) {
    Object.entries(filter).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });
  }
  if (!params.has("status")) params.set("status", "open");
  if (
    params.get("status") === "closed" &&
    !params.has("since") &&
    !params.has("after") &&
    !params.has("until") &&
    !params.has("before")
  ) {
    params.set("since", daysAgoIsoDate(30));
  }

  if (params.get("status")?.includes(",")) {
    const statuses = params.get("status")?.split(",") || [];

    const results = await Promise.all(
      statuses.map((status) => {
        const statusParams = new URLSearchParams(params);
        statusParams.set("status", status);
        return fetchNephthys<Ticket[]>(`/api/tickets?${statusParams}`, host, {
          revalidate: skipCache ? 0 : 5,
          apiKey,
        });
      }),
    );

    return results.flat() as Ticket[];
  }

  const results = await fetchNephthys<Ticket[]>(
    `/api/tickets?${params}`,
    host,
    {
      revalidate: skipCache ? 0 : 5,
      apiKey,
    },
  );

  return results;
}

export async function getTicket(
  host: string,
  id: number,
  apiKey?: string | null,
): Promise<Ticket> {
  if (!host) {
    throw new Error("Missing required parameter: host");
  }

  return fetchNephthys<Ticket>(`/api/ticket?id=${id}`, host, {
    revalidate: 5,
    apiKey,
  });
}

export type NephthysKeyCheck =
  | { valid: false }
  // `descriptions` is null when the queue was empty and there was nothing to
  // prove the key unlocks message content with.
  | { valid: true; descriptions: boolean | null };

/**
 * Try a key against a host. A valid key on an up-to-date Nephthys returns
 * tickets with `description`; an older Nephthys ignores the header entirely.
 */
export async function checkNephthysKey(
  host: string,
  apiKey: string,
): Promise<NephthysKeyCheck> {
  try {
    // Recent open tickets only: enough to see whether messages come back
    // without pulling the whole queue.
    const tickets = await fetchNephthys<Ticket[]>(
      `/api/tickets?status=open&since=${daysAgoIsoDate(7)}`,
      host,
      { apiKey },
    );
    if (!Array.isArray(tickets) || tickets.length === 0) {
      return { valid: true, descriptions: null };
    }
    return { valid: true, descriptions: "description" in tickets[0] };
  } catch (error) {
    if (isInvalidApiKeyError(error)) return { valid: false };
    throw error;
  }
}

// TODO: this really needs its own function in nephthys api
export async function getTicketsTTR(host: string) {
  if (!host) {
    throw new Error("Missing required parameter: host");
  }

  const params = new URLSearchParams();
  params.set("status", "closed");
  params.set("since", daysAgoIsoDate(365)); // last 365 days

  const results = await fetchNephthys<Ticket[]>(
    `/api/tickets?${params}`,
    host,
    // A year of closed tickets is too big for Next's 2 MB fetch cache, so
    // skip it (the caller's "use cache" keeps the small chart instead) and
    // give the slow request more time.
    { revalidate: 0, timeoutMs: 30_000 },
  );

  const chartData: { name: TimeDurations; value: number; fill: string }[] = [
    { name: "5 Minutes", value: 0, fill: "var(--color-primary)" },
    { name: "1 Hour", value: 0, fill: "var(--color-primary)" },
    { name: "12 Hours", value: 0, fill: "var(--color-primary)" },
    { name: "24 Hours", value: 0, fill: "var(--color-orange-400)" },
    { name: "4 Days", value: 0, fill: "var(--color-orange-400)" },
    { name: "7 Days", value: 0, fill: "var(--color-destructive)" },
    { name: "More", value: 0, fill: "var(--color-destructive)" },
  ];

  //Calculate the age of each closed ticket and update the chart data
  results.forEach((ticket) => {
    if (!ticket.closed_at || !ticket.created_at) return;
    const ageInMinutes =
      (new Date(ticket.closed_at).getTime() -
        new Date(ticket.created_at).getTime()) /
      (1000 * 60);

    if (ageInMinutes <= 5) {
      chartData[0].value++;
    } else if (ageInMinutes <= 60) {
      chartData[1].value++;
    } else if (ageInMinutes <= 720) {
      chartData[2].value++;
    } else if (ageInMinutes <= 1440) {
      chartData[3].value++;
    } else if (ageInMinutes <= 5760) {
      chartData[4].value++;
    } else if (ageInMinutes <= 10080) {
      chartData[5].value++;
    } else {
      chartData[6].value++;
    }
  });
  return chartData as TicketTTR;
}

export function daysAgoIsoDate(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}
