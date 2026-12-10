import { describe, expect, it } from "vitest";
import { checkRateLimits, MemoryRateLimitStore } from "@/lib/security/rate-limit";

describe("rate limiting", () => {
  it("allows up to max then blocks within a window", async () => {
    const store = new MemoryRateLimitStore(() => 1_000);
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await store.hit("k", 60, 3));
    expect(results).toEqual([true, true, true, false]);
  });
  it("resets in the next window and isolates keys", async () => {
    let t = 0;
    const store = new MemoryRateLimitStore(() => t);
    await store.hit("a", 60, 1);
    expect(await store.hit("a", 60, 1)).toBe(false);
    expect(await store.hit("b", 60, 1)).toBe(true);
    t = 61_000;
    expect(await store.hit("a", 60, 1)).toBe(true);
  });
  it("fails the combined check when any policy is exceeded", async () => {
    const store = new MemoryRateLimitStore(() => 0);
    const policy = { name: "p", windowSeconds: 60, max: 1 };
    expect(await checkRateLimits(store, [{ policy, subject: "x" }])).toBe(true);
    expect(await checkRateLimits(store, [{ policy, subject: "x" }, { policy, subject: "y" }])).toBe(false);
  });
});
