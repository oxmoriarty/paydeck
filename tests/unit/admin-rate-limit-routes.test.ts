import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

const state = { user: null as { id: string } | null, admins: new Set<string>(), calls: [] as string[], released: 0 };
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/server/payments", () => ({
  PaymentsNotConfigured: class extends Error {},
  paymentDeps: () => ({
    rpc: {
      getFinalizedTransaction: async (sig: string) => ({ slot: 5, meta: { err: { InstructionError: [0, "Custom"] } }, transaction: { signatures: [sig] } }),
      getSignatureStatus: async () => ({ confirmationStatus: "finalized", err: { InstructionError: [0, "Custom"] } }),
    },
  }),
  supabaseRpc: async (fn: string, args: Record<string, unknown>) => {
    state.calls.push(fn);
    if (fn === "is_payment_admin") return state.admins.has(String(args.p_user));
    if (fn === "admin_review_queue") return [];
    if (fn === "admin_review_detail") return { payment: { reference: "r", status: "requires_review", signature: "SIG1", updated_at: "2026-12-22T10:00:00.123456+00:00" } };
    if (fn === "admin_wallet_recovery_queue") return [];
    if (fn === "admin_wallet_recovery_history") return [];
    if (fn === "review_wallet_recovery") return { status: "approved" };
    if (fn === "admin_release_failed_invoice") {
      state.released += 1;
      return { outcome: "released", invoice_status: "open" };
    }
    throw new Error(`unexpected ${fn}`);
  },
}));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));

import { GET as list } from "@/app/api/admin/review/route";
import { GET as detail } from "@/app/api/admin/review/[reference]/route";
import { POST as release } from "@/app/api/admin/review/[reference]/release/route";
import { GET as recoveryList } from "@/app/api/admin/wallet-recovery/route";
import { POST as recoveryDecide } from "@/app/api/admin/wallet-recovery/[id]/decision/route";
import { MemoryAdminLimitStore, type AdminLimitStore } from "@/lib/security/admin-rate-limit";
import { setAdminLimitStoreForTests } from "@/server/admin/guard";

const ref = "pay_" + "a".repeat(24);
const ctx = { params: Promise.resolve({ reference: ref }) };
const rid = "11111111-1111-4111-8111-111111111111";
const rctx = { params: Promise.resolve({ id: rid }) };
const ip = (addr: string, extra: Record<string, string> = {}) => ({ "x-vercel-forwarded-for": addr, ...extra });
const get = (headers: Record<string, string> = ip("203.0.113.1")) => new Request("https://app.example/x", { headers });
const post = (body: unknown, headers: Record<string, string> = ip("203.0.113.1")) =>
  new Request("https://app.example/x", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.example", ...headers }, body: JSON.stringify(body) });
const releaseBody = { reason: "Explorer shows the transaction failed." };
const recoveryBody = { decision: "approved", explanation: "Evidence reviewed and accepted.", evidenceRefs: ["ticket-1"] };

let clock = 0;
const saved = { ...process.env };

beforeEach(() => {
  state.user = null;
  state.admins = new Set(["admin-1", "admin-2"]);
  state.calls = [];
  state.released = 0;
  clock = 1_000_000;
  process.env.VERCEL = "1";
  process.env.RATE_LIMIT_SECRET = "test-rate-limit-secret";
  for (const k of Object.keys(process.env)) if (k.startsWith("ADMIN_RATE_LIMIT_")) delete process.env[k];
  setAdminLimitStoreForTests(new MemoryAdminLimitStore(() => clock));
});
afterEach(() => {
  process.env = { ...saved };
  setAdminLimitStoreForTests(null);
});

async function statuses(n: number, fn: () => Promise<Response>) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await fn()).status);
  return out;
}

describe("authentication and authorization still come first", () => {
  it("anonymous and non admin users get 404, never admin data", async () => {
    expect((await list(get())).status).toBe(404);
    state.user = { id: "merchant-1" };
    expect((await list(get())).status).toBe(404);
    expect((await detail(get(), ctx)).status).toBe(404);
    expect((await release(post(releaseBody), ctx)).status).toBe(404);
    expect((await recoveryList(get())).status).toBe(404);
    expect((await recoveryDecide(post(recoveryBody), rctx)).status).toBe(404);
    expect(state.calls.every((c) => c === "is_payment_admin")).toBe(true);
  });

  it("non admins consuming the pre auth IP limit get 429, an admin from another IP is unaffected", async () => {
    process.env.ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN = "3";
    expect(await statuses(5, () => list(get()))).toEqual([404, 404, 404, 429, 429]);
    state.user = { id: "admin-1" };
    expect((await list(get(ip("203.0.113.99")))).status).toBe(200);
  });

  it("a rate limited non admin is not told more than a 404 would say", async () => {
    state.user = { id: "merchant-1" };
    const res = await detail(get(), ctx);
    expect(res.status).toBe(404);
    expect(res.headers.get("retry-after")).toBeNull();
  });
});

describe("category enforcement with 429 and Retry-After", () => {
  beforeEach(() => {
    state.user = { id: "admin-1" };
  });

  it("dashboard reads: 60 per minute", async () => {
    const out = await statuses(61, () => list(get()));
    expect(out.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(out[60]).toBe(429);
  });

  it("evidence reads: 30 per minute (stricter than the read category it also belongs to)", async () => {
    const out = await statuses(31, () => detail(get(), ctx));
    expect(out.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(out[30]).toBe(429);
  });

  it("administrative modifications: 5 per minute", async () => {
    const out = await statuses(6, () => recoveryDecide(post(recoveryBody), rctx));
    expect(out).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("verified failed invoice release: 3 per minute", async () => {
    const out = await statuses(5, () => release(post(releaseBody), ctx));
    expect(out).toEqual([200, 200, 200, 429, 429]);
    expect(state.released).toBe(3);
  });

  it("returns Retry-After and a generic body without internals", async () => {
    await statuses(3, () => release(post(releaseBody), ctx));
    clock += 10_000;
    const res = await release(post(releaseBody), ctx);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(Number(res.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    const text = JSON.stringify(await res.json());
    expect(text).toBe(JSON.stringify({ error: "rate_limited", message: "Too many requests. Try again later." }));
    expect(text).not.toMatch(/admin-1|203\.0\.113|release|\d{2}\b/);
  });

  it("counts failed requests: invalid bodies and cross site attempts use the allowance", async () => {
    const bad = () => release(post({}), ctx);
    expect(await statuses(3, bad)).toEqual([400, 400, 400]);
    expect((await release(post(releaseBody), ctx)).status).toBe(429);
    state.user = { id: "admin-2" };
    clock += 120_000;
    const cross = () => release(post(releaseBody, ip("203.0.113.1", { origin: "https://evil.example" })), ctx);
    expect(await statuses(3, cross)).toEqual([403, 403, 403]);
    expect((await cross()).status).toBe(429);
  });

  it("the allowance resets in the next window", async () => {
    await statuses(4, () => release(post(releaseBody), ctx));
    expect((await release(post(releaseBody), ctx)).status).toBe(429);
    clock += 60_000;
    expect((await release(post(releaseBody), ctx)).status).toBe(200);
  });

  it("limits are configurable through env", async () => {
    process.env.ADMIN_RATE_LIMIT_MODIFY_PER_MIN = "2";
    expect(await statuses(3, () => recoveryDecide(post(recoveryBody), rctx))).toEqual([200, 200, 429]);
  });

  it("concurrent requests cannot exceed the limit", async () => {
    const res = await Promise.all(Array.from({ length: 10 }, () => release(post(releaseBody), ctx)));
    expect(res.filter((r) => r.status === 200)).toHaveLength(3);
    expect(res.filter((r) => r.status === 429)).toHaveLength(7);
    expect(state.released).toBe(3);
  });
});

describe("IP protection and header bypass attempts", () => {
  it("a second administrator on the same IP shares the IP limit", async () => {
    state.user = { id: "admin-1" };
    await statuses(3, () => release(post(releaseBody), ctx));
    state.user = { id: "admin-2" };
    expect((await release(post(releaseBody), ctx)).status).toBe(429);
  });

  it("one administrator cannot escape the per admin limit by changing IP", async () => {
    state.user = { id: "admin-1" };
    const out: number[] = [];
    for (let i = 0; i < 5; i++) out.push((await release(post(releaseBody, ip(`203.0.113.${10 + i}`)), ctx)).status);
    expect(out).toEqual([200, 200, 200, 429, 429]);
  });

  it("spoofed x-forwarded-for, x-real-ip and forwarded values do not create new buckets", async () => {
    state.user = { id: "admin-2" };
    state.admins.add("admin-3");
    const out: number[] = [];
    for (let i = 0; i < 5; i++) {
      state.user = { id: i % 2 ? "admin-2" : "admin-3" };
      const spoof = ip("203.0.113.1", { "x-forwarded-for": `198.51.100.${i}`, "x-real-ip": `198.51.100.${i}`, forwarded: `for=198.51.100.${i}` });
      out.push((await release(post(releaseBody, spoof), ctx)).status);
    }
    expect(out).toEqual([200, 200, 200, 429, 429]);
  });

  it("spoofed headers alone cannot move a request out of the shared unknown bucket off Vercel", async () => {
    delete process.env.VERCEL;
    process.env.ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN = "2";
    const spoofed = (i: number) => get({ "x-forwarded-for": `198.51.100.${i}`, "x-real-ip": `198.51.100.${i}` });
    let i = 0;
    expect(await statuses(4, async () => list(spoofed(i++)))).toEqual([404, 404, 429, 429]);
  });
});

describe("failure behavior", () => {
  it("fails closed with 503 and no data when the shared store is unavailable", async () => {
    state.user = { id: "admin-1" };
    const broken: AdminLimitStore = { consume: async () => { throw new Error("db down with secret detail"); } };
    setAdminLimitStoreForTests(broken);
    const res = await list(get());
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(JSON.stringify(await res.json())).not.toMatch(/secret|db down/);
    expect(state.calls).toEqual([]);
  });
});

describe("rate limiting does not replace audit logging", () => {
  beforeEach(() => {
    state.user = { id: "admin-1" };
  });
  it("allowed modifications reach the audited database function; limited ones never do", async () => {
    await statuses(7, () => recoveryDecide(post(recoveryBody), rctx));
    expect(state.calls.filter((c) => c === "review_wallet_recovery")).toHaveLength(5);
  });
  it("a limited release runs no release function, so no decision or audit row can be written", async () => {
    await statuses(6, () => release(post(releaseBody), ctx));
    expect(state.calls.filter((c) => c === "admin_release_failed_invoice")).toHaveLength(3);
  });
  it("a request with a client supplied admin id is rejected by validation and never reaches the audited function", async () => {
    expect((await recoveryDecide(post({ ...recoveryBody, adminId: "admin-2" }), rctx)).status).toBe(400);
    expect(state.calls).not.toContain("review_wallet_recovery");
  });
});
