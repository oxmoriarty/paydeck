import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

const state = { user: null as { id: string } | null, admins: new Set<string>(), calls: [] as string[], historyFails: false };
const pending = [{ id: "p1", merchant_review_state: "pending" }];
const history = [
  { id: "p1", state: "pending_review" },
  { id: "a1", state: "awaiting_cooldown" },
  { id: "r1", state: "rejected" },
  { id: "c1", state: "completed" },
  { id: "x1", state: "cancelled" },
];
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/server/payments", () => ({
  PaymentsNotConfigured: class extends Error {},
  supabaseRpc: async (fn: string, args: Record<string, unknown>) => {
    state.calls.push(fn);
    if (fn === "is_payment_admin") return state.admins.has(String(args.p_user));
    if (fn === "admin_wallet_recovery_queue") return pending;
    if (fn === "admin_wallet_recovery_history") {
      if (state.historyFails) throw new Error("function does not exist");
      return history;
    }
    throw new Error(`unexpected ${fn}`);
  },
}));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));

import { GET } from "@/app/api/admin/wallet-recovery/route";
import { MemoryAdminLimitStore } from "@/lib/security/admin-rate-limit";
import { setAdminLimitStoreForTests } from "@/server/admin/guard";

const req = () => new Request("https://app.example/x");

beforeEach(() => {
  state.user = null;
  state.admins = new Set(["admin-1"]);
  state.calls = [];
  state.historyFails = false;
  setAdminLimitStoreForTests(new MemoryAdminLimitStore());
  for (const k of ["READ", "PREAUTH_IP"]) process.env[`ADMIN_RATE_LIMIT_${k}_PER_MIN`] = "1000";
});

describe("GET /api/admin/wallet-recovery", () => {
  it("refuses anonymous and non admin users with 404 and runs no recovery function", async () => {
    expect((await GET(req())).status).toBe(404);
    state.user = { id: "merchant-1" };
    expect((await GET(req())).status).toBe(404);
    expect(state.calls.every((c) => c === "is_payment_admin")).toBe(true);
  });

  it("returns the pending queue under the existing key and the history of all states", async () => {
    state.user = { id: "admin-1" };
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.requests).toEqual(pending);
    expect(body.history_available).toBe(true);
    expect(body.history.map((h: { state: string }) => h.state)).toEqual(["pending_review", "awaiting_cooldown", "rejected", "completed", "cancelled"]);
  });

  it("still returns the pending queue with an empty history when the history function fails", async () => {
    state.user = { id: "admin-1" };
    state.historyFails = true;
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ requests: pending, history: [], history_available: false });
  });
});
