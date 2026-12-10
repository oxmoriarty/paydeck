import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

const state = { user: null as { id: string } | null, admins: new Set<string>(), calls: [] as string[] };
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/server/payments", () => ({
  PaymentsNotConfigured: class extends Error {},
  paymentDeps: () => {
    throw new Error("must not be reached");
  },
  supabaseRpc: async (fn: string, args: Record<string, unknown>) => {
    state.calls.push(fn);
    if (fn === "is_payment_admin") return state.admins.has(String(args.p_user));
    if (fn === "admin_review_queue") return [];
    if (fn === "admin_review_detail") return null;
    throw new Error(`unexpected ${fn}`);
  },
}));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));

import { GET as list } from "@/app/api/admin/review/route";
import { GET as detail } from "@/app/api/admin/review/[reference]/route";
import { POST as decide } from "@/app/api/admin/review/[reference]/decision/route";
import { requireAdminPage } from "@/server/admin";
import { setAdminLimitStoreForTests } from "@/server/admin/guard";
import { MemoryAdminLimitStore } from "@/lib/security/admin-rate-limit";

const ref = "pay_" + "a".repeat(24);
const ctx = { params: Promise.resolve({ reference: ref }) };
const post = (body: unknown, origin = "https://app.example") =>
  new Request("https://app.example/x", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
const body = { action: "unresolved", explanation: "A valid explanation here.", evidenceRefs: ["ticket-1"] };

beforeEach(() => {
  state.user = null;
  state.admins = new Set(["admin-1"]);
  state.calls = [];
  setAdminLimitStoreForTests(new MemoryAdminLimitStore());
  // These tests exercise authorization and validation with many calls. Limit behavior has its own tests.
  for (const k of ["READ", "EVIDENCE", "MODIFY", "RELEASE", "PREAUTH_IP"]) process.env[`ADMIN_RATE_LIMIT_${k}_PER_MIN`] = "1000";
});

describe("admin routes authorization", () => {
  it("anonymous users get 404 and no admin function runs", async () => {
    expect((await list(new Request("https://app.example/x"))).status).toBe(404);
    expect((await detail(new Request("https://app.example/x"), ctx)).status).toBe(404);
    expect((await decide(post(body), ctx)).status).toBe(404);
    expect(state.calls).toEqual([]);
  });

  it("a signed in non admin (for example a merchant) gets 404 on every route and page", async () => {
    state.user = { id: "merchant-1" };
    expect((await list(new Request("https://app.example/x"))).status).toBe(404);
    expect((await detail(new Request("https://app.example/x"), ctx)).status).toBe(404);
    expect((await decide(post(body), ctx)).status).toBe(404);
    await expect(requireAdminPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(state.calls.every((c) => c === "is_payment_admin")).toBe(true);
  });

  it("an admin can list and read, and a cross site decision is refused", async () => {
    state.user = { id: "admin-1" };
    expect((await list(new Request("https://app.example/x"))).status).toBe(200);
    expect((await detail(new Request("https://app.example/x"), ctx)).status).toBe(404);
    expect((await decide(post(body, "https://evil.example"), ctx)).status).toBe(403);
    expect((await decide(post({ ...body, status: "confirmed" }), ctx)).status).toBe(400);
    expect((await decide(post({ ...body, explanation: "x" }), ctx)).status).toBe(400);
    await expect(requireAdminPage()).resolves.toEqual({ id: "admin-1" });
  });
});
