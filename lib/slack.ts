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
