import { describe, expect, test } from "bun:test";
import { normalizeNephthysHost } from "./nephthys";

describe("normalizeNephthysHost", () => {
  test("accepts and lowercases public hostnames, with or without a port", () => {
    expect(normalizeNephthysHost(" Nephthys.HackClub.com ")).toBe(
      "nephthys.hackclub.com",
    );
    expect(normalizeNephthysHost("help.example.org:8443")).toBe(
      "help.example.org:8443",
    );
  });

  test("rejects anything that could point the server somewhere internal", () => {
    for (const host of [
      "localhost",
      "localhost:3000",
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.1:80",
      "[::1]",
      "app.localhost",
      "metadata.google.internal",
      "evil.com/path",
      "evil.com?x=",
      "user@evil.com",
      "evil.com#",
      "",
    ]) {
      expect(normalizeNephthysHost(host)).toBeNull();
    }
    expect(normalizeNephthysHost(undefined)).toBeNull();
    expect(normalizeNephthysHost({ host: "evil.com" })).toBeNull();
  });
});
