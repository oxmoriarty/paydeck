import { describe, expect, it } from "vitest";
import { isRecentSignIn, RECENT_SIGN_IN_SECONDS } from "@/lib/security/recent-auth";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();

describe("isRecentSignIn", () => {
  it("accepts a sign in within the window, including the boundary", () => {
    expect(isRecentSignIn(ago(5), NOW)).toBe(true);
    expect(isRecentSignIn(ago(RECENT_SIGN_IN_SECONDS), NOW)).toBe(true);
  });
  it("rejects an old sign in", () => {
    expect(isRecentSignIn(ago(RECENT_SIGN_IN_SECONDS + 1), NOW)).toBe(false);
    expect(isRecentSignIn(ago(7 * 86400), NOW)).toBe(false);
  });
  it("fails closed on missing, invalid or future timestamps", () => {
    expect(isRecentSignIn(null, NOW)).toBe(false);
    expect(isRecentSignIn(undefined, NOW)).toBe(false);
    expect(isRecentSignIn("", NOW)).toBe(false);
    expect(isRecentSignIn("not a date", NOW)).toBe(false);
    expect(isRecentSignIn(ago(-3600), NOW)).toBe(false);
  });
});
