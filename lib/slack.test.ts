import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { parseTicketRef, verifySlackRequest } from "./slack";

const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const BODY = "command=%2Fhorus&text=escalate+18644&user_id=U09";

function signed(body: string, at: number, secret = SECRET) {
  const sig = createHmac("sha256", secret)
    .update(`v0:${at}:${body}`)
    .digest("hex");
  return new Headers({
    "x-slack-request-timestamp": String(at),
    "x-slack-signature": `v0=${sig}`,
  });
}

describe("verifySlackRequest", () => {
  const now = 1_798_857_904_000;
  const at = now / 1000;

  test("accepts a request Slack signed", () => {
    expect(verifySlackRequest(BODY, signed(BODY, at), SECRET, now)).toBe(true);
  });

  test("refuses a tampered body, another secret, or a stale replay", () => {
    const headers = signed(BODY, at);
    expect(verifySlackRequest(`${BODY}x`, headers, SECRET, now)).toBe(false);
    expect(
      verifySlackRequest(BODY, signed(BODY, at, "other"), SECRET, now),
    ).toBe(false);
    // Signed correctly, but 6 minutes old.
    expect(verifySlackRequest(BODY, signed(BODY, at - 360), SECRET, now)).toBe(
      false,
    );
    expect(verifySlackRequest(BODY, new Headers(), SECRET, now)).toBe(false);
  });
});

describe("parseTicketRef", () => {
  test("reads numbers, #numbers and both kinds of thread link", () => {
    expect(parseTicketRef("18644")).toEqual({ id: 18644 });
    expect(parseTicketRef(" #18644 ")).toEqual({ id: 18644 });
    expect(
      parseTicketRef(
        "https://hackclub.slack.com/archives/C0AP0NMSP3P/p1793145301298509",
      ),
    ).toEqual({ ts: "1793145301.298509" });
    // Slack wraps pasted links in <>, and reply links carry ?thread_ts.
    expect(
      parseTicketRef(
        "<https://hackclub.slack.com/archives/C0AP0NMSP3P/p1793145999000100?thread_ts=1793145301.298509&cid=C0AP0NMSP3P>",
      ),
    ).toEqual({ ts: "1793145301.298509" });
  });

  test("refuses things that aren't tickets", () => {
    expect(parseTicketRef("stardance")).toBeNull();
    expect(parseTicketRef("12ab")).toBeNull();
    expect(parseTicketRef("")).toBeNull();
  });
});
