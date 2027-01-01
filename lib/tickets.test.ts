import { describe, expect, test } from "bun:test";
import type { Ticket } from "@/types/nephthys";
import {
  categoryCounts,
  isNewTicket,
  needsBump,
  slackToPlainText,
  ticketDisplayTitle,
  ticketMatches,
  UNTITLED_TICKET,
  waitingOn,
} from "./tickets";

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 42,
    title: "Hackatime isn't tracking my time",
    status: "OPEN",
    opened_by: { id: 1, slack_id: "U01", username: "orpheus" },
    closed_by: null,
    assigned_to: null,
    reopened_by: null,
    team_tags: ["hackatime"],
    category_tag: "bug",
    created_at: new Date().toISOString(),
    closed_at: null,
    message_ts: "1775942657.605349",
    ...overrides,
  };
}

describe("slackToPlainText", () => {
  test("unwraps links, mentions and channels", () => {
    expect(
      slackToPlainText(
        "see <https://example.com|the docs> and <https://x.dev>, ping <@U0123ABC> in <#C0456|help>",
      ),
    ).toBe("see the docs and https://x.dev, ping @U0123ABC in #help");
  });

  test("drops formatting markers but keeps snake_case", () => {
    expect(
      slackToPlainText('*"Sign in"* then _wait_, ~no~ `v1.0` in my_var_name'),
    ).toBe('"Sign in" then wait, no v1.0 in my_var_name');
  });

  test("decodes entities after unwrapping", () => {
    expect(slackToPlainText("a &lt;b&gt; &amp; <!here>")).toBe("a <b> & @here");
  });
});

describe("ticketDisplayTitle", () => {
  test("uses the AI title when there is one", () => {
    expect(ticketDisplayTitle(ticket())).toBe(
      "Hackatime isn't tracking my time",
    );
  });

  test("falls back to the description for Nephthys' placeholder", () => {
    expect(
      ticketDisplayTitle(
        ticket({
          title: UNTITLED_TICKET,
          description: "my  <@U1> project\nbroke",
        }),
      ),
    ).toBe("my @U1 project broke");
  });

  test("truncates long descriptions", () => {
    const title = ticketDisplayTitle(
      ticket({ title: null, description: "word ".repeat(100) }),
    );
    expect(title.length).toBeLessThanOrEqual(91);
    expect(title.endsWith("…")).toBe(true);
  });

  test("falls back to the id without a description", () => {
    expect(ticketDisplayTitle(ticket({ title: UNTITLED_TICKET }))).toBe(
      "Ticket #42",
    );
  });
});

describe("ticketMatches", () => {
  test("matches title, description, people and tags case-insensitively", () => {
    const t = ticket({ description: "Error: ENOENT when running wakatime" });
    expect(ticketMatches(t, "HACKATIME")).toBe(true);
    expect(ticketMatches(t, "enoent")).toBe(true);
    expect(ticketMatches(t, "orph")).toBe(true);
    expect(ticketMatches(t, "bug")).toBe(true);
    expect(ticketMatches(t, "payout")).toBe(false);
  });

  test("matches ids with or without #", () => {
    expect(ticketMatches(ticket(), "#4")).toBe(true);
    expect(ticketMatches(ticket(), "42")).toBe(true);
    expect(ticketMatches(ticket(), "43")).toBe(false);
  });

  test("empty query matches everything", () => {
    expect(ticketMatches(ticket(), "  ")).toBe(true);
  });
});

describe("claim triage", () => {
  const now = Date.parse("2027-01-10T12:00:00Z");
  const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();
  const helper = { id: 2, slack_id: "U02", username: "fsh" };

  test("a week-old claim with no reply needs a bump, a fresh one doesn't", () => {
    expect(
      needsBump(ticket({ assigned_to: helper, created_at: daysAgo(8) }), now),
    ).toBe(true);
    expect(
      needsBump(ticket({ assigned_to: helper, created_at: daysAgo(6) }), now),
    ).toBe(false);
  });

  test("recent activity resets the clock on an old claim", () => {
    const t = ticket({
      assigned_to: helper,
      created_at: daysAgo(60),
      activity: { at: daysAgo(2), by: "helper" },
    });
    expect(needsBump(t, now)).toBe(false);
    expect(waitingOn(t)).toBe("user");
  });

  test("the user replying puts it back on the helper after a day", () => {
    const base = { assigned_to: helper, created_at: daysAgo(30) };
    expect(
      needsBump(
        ticket({ ...base, activity: { at: daysAgo(2), by: "user" } }),
        now,
      ),
    ).toBe(true);
    expect(
      needsBump(
        ticket({ ...base, activity: { at: daysAgo(0.5), by: "user" } }),
        now,
      ),
    ).toBe(false);
  });

  test("unclaimed tickets are never bumps, only new or waiting", () => {
    const t = ticket({ created_at: daysAgo(30) });
    expect(needsBump(t, now)).toBe(false);
    expect(waitingOn(t)).toBe("helper");
    expect(isNewTicket(ticket({ created_at: daysAgo(0.5) }), now)).toBe(true);
    expect(isNewTicket(ticket({ created_at: daysAgo(2) }), now)).toBe(false);
  });

  test("categoryCounts ranks busiest first and skips untagged", () => {
    expect(
      categoryCounts([
        ticket({ category_tag: "grant_cards" }),
        ticket({ category_tag: "fulfillment" }),
        ticket({ category_tag: "fulfillment" }),
        ticket({ category_tag: null }),
      ]),
    ).toEqual([
      ["fulfillment", 2],
      ["grant_cards", 1],
    ]);
  });
});
