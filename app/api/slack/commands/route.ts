import { describeError } from "@/lib/errors";
import { slack, verifySlackRequest } from "@/lib/slack";
import {
  escalateModal,
  horusUserBySlackId,
  parseEscalateArgs,
  pickInstance,
} from "@/lib/slack-commands";

const HELP = [
  "*Horus commands*",
  "`/horus escalate [ticket]`: hand a ticket up a tier. Run it in the help channel, or add the instance: `/horus escalate stardance 18644`.",
].join("\n");

/** Only the person who ran the command sees it. */
const ephemeral = (text: string) =>
  Response.json({ response_type: "ephemeral", text });

/**
 * Slack slash command `/horus`. Slack needs an answer within 3 seconds, and
 * a modal has to be opened within that time too, so this only does the
 * lookups the modal needs; the ticket is checked when it's submitted.
 */
export async function POST(request: Request) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  const token = process.env.SLACK_BOT_TOKEN;
  if (!secret || !token)
    return new Response("Slack isn't set up on this Horus.", { status: 503 });

  const raw = await request.text();
  if (!verifySlackRequest(raw, request.headers, secret))
    return new Response("Bad signature", { status: 401 });

  const form = new URLSearchParams(raw);
  if (form.get("ssl_check")) return new Response(null, { status: 200 });

  const [sub = "", ...args] = (form.get("text") ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (sub.toLowerCase() !== "escalate") return ephemeral(HELP);

  const user = await horusUserBySlackId(String(form.get("user_id")));
  if (!user)
    return ephemeral(
      `You don't have a Horus account yet. Sign in once at ${process.env.BETTER_AUTH_URL ?? "Horus"} and try again.`,
    );

  const { slug, ticket } = parseEscalateArgs(args);
  const picked = await pickInstance(
    user.id,
    String(form.get("channel_id")),
    slug,
  );
  if ("error" in picked) return ephemeral(picked.error);

  try {
    await slack(
      "views.open",
      {
        trigger_id: form.get("trigger_id") ?? undefined,
        view: JSON.stringify(
          await escalateModal(picked.instance, ticket, {
            slug: picked.instance.slug,
            responseUrl: form.get("response_url"),
          }),
        ),
      },
      token,
      { post: true },
    );
  } catch (error) {
    console.error(`[slack /horus] views.open: ${describeError(error)}`);
    return ephemeral("Couldn't open the escalate dialog. Try again?");
  }
  return new Response(null, { status: 200 });
}
