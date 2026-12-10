import { describe, expect, it } from "vitest";
import { BACKOFF_CAP_SECONDS, backoffSeconds, MAX_RECONCILE_ATTEMPTS } from "@/lib/payments/retry-policy";
import { bearerMatches } from "@/lib/security/bearer";

describe("backoffSeconds", () => {
  it("doubles from 30 seconds and is capped", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(backoffSeconds)).toEqual([30, 60, 120, 240, 480, 960, 1920, 3600]);
    expect(backoffSeconds(9)).toBe(BACKOFF_CAP_SECONDS);
    expect(backoffSeconds(1000)).toBe(BACKOFF_CAP_SECONDS);
  });

  it("is deterministic and never decreases", () => {
    let prev = 0;
    for (let n = 1; n <= MAX_RECONCILE_ATTEMPTS + 5; n++) {
      expect(backoffSeconds(n)).toBe(backoffSeconds(n));
      expect(backoffSeconds(n)).toBeGreaterThanOrEqual(prev);
      prev = backoffSeconds(n);
    }
  });

  it("keeps retrying for more than a day before sending a payment to review", () => {
    let total = 0;
    for (let n = 1; n < MAX_RECONCILE_ATTEMPTS; n++) total += backoffSeconds(n);
    expect(total).toBeGreaterThan(24 * 3600);
  });

  it("treats invalid attempt numbers as the first", () => {
    expect(backoffSeconds(0)).toBe(30);
    expect(backoffSeconds(-4)).toBe(30);
  });
});

describe("bearerMatches", () => {
  const secret = "a".repeat(24);
  it("accepts the exact bearer secret from either configured secret", () => {
    expect(bearerMatches(`Bearer ${secret}`, [secret, undefined])).toBe(true);
    expect(bearerMatches(`Bearer ${secret}`, [undefined, secret])).toBe(true);
  });
  it("rejects missing, wrong, differently sized and prefix-only headers", () => {
    expect(bearerMatches(null, [secret])).toBe(false);
    expect(bearerMatches("", [secret])).toBe(false);
    expect(bearerMatches(`Bearer ${"b".repeat(24)}`, [secret])).toBe(false);
    expect(bearerMatches(`Bearer ${secret}x`, [secret])).toBe(false);
    expect(bearerMatches(`Bearer ${secret.slice(1)}`, [secret])).toBe(false);
    expect(bearerMatches(secret, [secret])).toBe(false);
  });
  it("is disabled when no secret, or only a short secret, is configured", () => {
    expect(bearerMatches("Bearer ", [undefined, ""])).toBe(false);
    expect(bearerMatches("", [undefined])).toBe(false);
    expect(bearerMatches("Bearer short", ["short"])).toBe(false);
  });
});
