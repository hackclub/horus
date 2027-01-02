import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { Ticket } from "@/types/nephthys";

const store = new Map<string, unknown>();
mock.module("./redis", () => ({
  redis: {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: unknown) => store.set(k, v),
  },
}));

const { syncTicketActivity, withActivity, readActivity } = await import(
  "./slack-activity"
);

function ticket(ts: string, openedBy: string): Ticket {
  return {
    id: Number(ts.split(".")[0]),
    title: "t",
    status: "IN_PROGRESS",
    opened_by: { id: 1, slack_id: openedBy },
    closed_by: null,
    assigned_to: { id: 2, slack_id: "UHELPER" },
    reopened_by: null,
    team_tags: [],
    created_at: new Date().toISOString(),
    closed_at: null,
    message_ts: ts,
  };
}

// Three threads: the opener replied last, a helper replied last, only the
// welcome bot replied. Plus an unrelated channel message.
const history = [
  { ts: "100.000001", latest_reply: "150.000001" },
  { ts: "200.000001", latest_reply: "250.000001" },
  { ts: "300.000001", latest_reply: "301.000001" },
  { ts: "400.000001" },
];
const lastReplies: Record<string, object> = {
  "100.000001": { ts: "150.000001", user: "UOPENER1" },
  "200.000001": { ts: "250.000001", user: "UHELPER" },
  "300.000001": { ts: "301.000001", user: "UBOT", bot_id: "B1" },
};
let calls: string[] = [];

beforeEach(() => {
  store.clear();
  calls = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const method = url.pathname.split("/").pop() as string;
    calls.push(method);
    if (method === "conversations.history")
      return Response.json({ ok: true, messages: history });
    const ts = url.searchParams.get("ts") as string;
    return Response.json({
      ok: true,
      messages: [{ ts }, lastReplies[ts]],
    });
  }) as typeof fetch;
});
afterEach(() => mock.restore());

const tickets = [
  ticket("100.000001", "UOPENER1"),
  ticket("200.000001", "UOPENER2"),
  ticket("300.000001", "UOPENER3"),
];

test("records who replied last, relative to the opener", async () => {
  await syncTicketActivity({
    instanceId: "i1",
    channel: "C1",
    tickets,
    token: "xoxb",
  });
  const out = withActivity(tickets, await readActivity("i1"));
  expect(out.map((t) => t.activity?.by)).toEqual(["user", "helper", "bot"]);
  expect(out[0].activity?.at).toBe(new Date(150_000.001).toISOString());
});

test("only looks up threads whose latest reply changed", async () => {
  const args = { instanceId: "i1", channel: "C1", tickets, token: "xoxb" };
  await syncTicketActivity(args);
  calls = [];
  history[1] = { ts: "200.000001", latest_reply: "260.000001" };
  lastReplies["200.000001"] = { ts: "260.000001", user: "UOPENER2" };
  await syncTicketActivity(args);
  expect(calls).toEqual(["conversations.history", "conversations.replies"]);
  const out = withActivity(tickets, await readActivity("i1"));
  expect(out[1].activity?.by).toBe("user");
});
