import { createHmac, timingSafeEqual } from "node:crypto";

const SLACK_API = "https://slack.com/api";

export class SlackRateLimited extends Error {}

type Params = Record<string, string | number | boolean | undefined>;

/**
 * Calls a Slack Web API method with the bot token. Reads go as GET; pass
 * `post` for methods that write (chat.postMessage and friends).
 */
export async function slack<T>(
  method: string,
  params: Params,
  token: string,
  { post = false }: { post?: boolean } = {},
): Promise<T> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined) query.set(k, String(v));
  const res = await fetch(
    post ? `${SLACK_API}/${method}` : `${SLACK_API}/${method}?${query}`,
    {
      method: post ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}` },
      body: post ? query : undefined,
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    },
  );
  if (res.status === 429) throw new SlackRateLimited(method);
  const body = (await res.json()) as { ok: boolean; error?: string } & T;
  if (!body.ok) throw new Error(`slack ${method}: ${body.error}`);
  return body;
}

/** Escapes text for Slack mrkdwn, so user input can't inject mentions. */
export function slackEscape(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Checks Slack's request signature (HMAC of the raw body with the app's
 * signing secret), and refuses anything older than 5 minutes so a captured
 * request can't be replayed.
 */
export function verifySlackRequest(
  rawBody: string,
  headers: Headers,
  secret: string,
  now = Date.now(),
): boolean {
  const timestamp = headers.get("x-slack-request-timestamp");
  const signature = headers.get("x-slack-signature");
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type TicketRef = { id: number } | { ts: string };

/**
 * A ticket as a helper would paste it: `18644`, `#18644`, or a link to its
 * Slack thread (`…/p1793145301298509` or `…thread_ts=1793145301.298509`).
 */
export function parseTicketRef(raw: string): TicketRef | null {
  const text = raw.trim().replace(/^<|>$/g, "");
  const id = /^#?(\d{1,9})$/.exec(text);
  if (id) return { id: Number(id[1]) };
  const threadTs = /thread_ts=(\d{10}\.\d{6})/.exec(text);
  if (threadTs) return { ts: threadTs[1] };
  const permalink = /\/p(\d{10})(\d{6})(?:\D|$)/.exec(text);
  if (permalink) return { ts: `${permalink[1]}.${permalink[2]}` };
  return null;
}
