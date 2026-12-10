import { describe, expect, it } from "vitest";
import {
  adminIpHash,
  adminLimitsFromEnv,
  checkAdminLimits,
  checkPreauthIpLimit,
  MemoryAdminLimitStore,
  parseAdminLimit,
} from "@/lib/security/admin-rate-limit";
import { trustedClientIp } from "@/lib/security/ip";

const limits = adminLimitsFromEnv({});
const h = (o: Record<string, string>) => new Headers(o);

describe("admin limit configuration", () => {
  it("uses the specified defaults", () => {
    expect(limits).toEqual({ read: 60, evidence: 30, modify: 5, release: 3, preauthIp: 120 });
  });
  it("reads env overrides and never turns invalid values into unlimited", () => {
    const l = adminLimitsFromEnv({ ADMIN_RATE_LIMIT_MODIFY_PER_MIN: "7", ADMIN_RATE_LIMIT_READ_PER_MIN: "0", ADMIN_RATE_LIMIT_EVIDENCE_PER_MIN: "abc" });
    expect(l.modify).toBe(7);
    expect(l.read).toBe(60);
    expect(l.evidence).toBe(30);
    expect(parseAdminLimit("-1", 5)).toBe(5);
    expect(parseAdminLimit("99999", 5)).toBe(5);
    expect(parseAdminLimit("", 5)).toBe(5);
  });
});

describe("admin limiter decisions", () => {
  it("denies the call after the category maximum and reports retry time", async () => {
    const t = 10_000;
    const store = new MemoryAdminLimitStore(() => t);
    const input = { categories: ["release" as const], adminId: "a1", ipHash: "ip1" };
    const out = [];
    for (let i = 0; i < 4; i++) out.push(await checkAdminLimits(store, limits, input));
    expect(out.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(out[3].retryAfterSeconds).toBe(50);
  });

  it("resets in the next window", async () => {
    let t = 0;
    const store = new MemoryAdminLimitStore(() => t);
    const input = { categories: ["release" as const], adminId: "a1", ipHash: "ip1" };
    for (let i = 0; i < 4; i++) await checkAdminLimits(store, limits, input);
    t = 60_000;
    expect((await checkAdminLimits(store, limits, input)).allowed).toBe(true);
  });

  it("applies the stricter limit when a route has several categories", async () => {
    const store = new MemoryAdminLimitStore(() => 0);
    const input = { categories: ["modify" as const, "release" as const], adminId: "a1", ipHash: "ip1" };
    const out = [];
    for (let i = 0; i < 5; i++) out.push((await checkAdminLimits(store, limits, input)).allowed);
    expect(out).toEqual([true, true, true, false, false]);
  });

  it("limits per IP across different administrators", async () => {
    const store = new MemoryAdminLimitStore(() => 0);
    const out = [];
    for (let i = 0; i < 4; i++) out.push((await checkAdminLimits(store, limits, { categories: ["release"], adminId: `admin-${i}`, ipHash: "shared-ip" })).allowed);
    expect(out).toEqual([true, true, true, false]);
  });

  it("limits per administrator across different IPs", async () => {
    const store = new MemoryAdminLimitStore(() => 0);
    const out = [];
    for (let i = 0; i < 4; i++) out.push((await checkAdminLimits(store, limits, { categories: ["release"], adminId: "same-admin", ipHash: `ip-${i}` })).allowed);
    expect(out).toEqual([true, true, true, false]);
  });

  it("counts concurrent requests exactly", async () => {
    const store = new MemoryAdminLimitStore(() => 0);
    const input = { categories: ["modify" as const], adminId: "a1", ipHash: "ip1" };
    const results = await Promise.all(Array.from({ length: 20 }, () => checkAdminLimits(store, limits, input)));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  });

  it("limits unauthenticated floods by IP before authentication", async () => {
    const store = new MemoryAdminLimitStore(() => 0);
    const out = [];
    for (let i = 0; i < 121; i++) out.push((await checkPreauthIpLimit(store, limits, "flood-ip")).allowed);
    expect(out.filter(Boolean)).toHaveLength(120);
    expect((await checkPreauthIpLimit(store, limits, "other-ip")).allowed).toBe(true);
  });

  it("hashes the IP with a secret so keys hold no raw address", () => {
    const a = adminIpHash("secret-secret-secret-1", "203.0.113.5");
    expect(a).not.toContain("203.0.113.5");
    expect(a).not.toBe(adminIpHash("secret-secret-secret-2", "203.0.113.5"));
  });
});

describe("trusted client IP (spoofed header resistance)", () => {
  it("on Vercel uses only the platform header and ignores x-forwarded-for", () => {
    const env = { VERCEL: "1" };
    expect(trustedClientIp(h({ "x-vercel-forwarded-for": "203.0.113.5", "x-forwarded-for": "1.2.3.4" }), env)).toBe("203.0.113.5");
    expect(trustedClientIp(h({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }), env)).toBe("unknown");
  });
  it("rejects values that are not IP addresses", () => {
    expect(trustedClientIp(h({ "x-vercel-forwarded-for": "not-an-ip; drop table" }), { VERCEL: "1" })).toBe("unknown");
  });
  it("outside Vercel ignores forwarding headers unless trusted hops are configured", () => {
    expect(trustedClientIp(h({ "x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8" }), {})).toBe("unknown");
  });
  it("with trusted hops takes the entry added by the trusted proxy, not the client supplied first entry", () => {
    const env = { ADMIN_TRUSTED_PROXY_HOPS: "1" };
    expect(trustedClientIp(h({ "x-forwarded-for": "9.9.9.9, 8.8.8.8, 203.0.113.5" }), env)).toBe("203.0.113.5");
    expect(trustedClientIp(h({ "x-forwarded-for": "1.1.1.1" }), env)).toBe("1.1.1.1");
    expect(trustedClientIp(h({}), env)).toBe("unknown");
    expect(trustedClientIp(h({ "x-forwarded-for": "9.9.9.9, 203.0.113.5" }), { ADMIN_TRUSTED_PROXY_HOPS: "2" })).toBe("9.9.9.9");
  });
});
