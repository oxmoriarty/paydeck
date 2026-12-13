import { beforeEach, describe, expect, it, vi } from "vitest";

/** Before 20261231020000 is applied the reset functions do not exist. Nothing may answer 500, and the sweep must still run. */
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ code: "PGRST202" as string | null, user: { id: "u1" } as { id: string } | null }));
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    rpc: async () => ({ data: null, error: h.code ? { code: h.code, message: "x" } : null }),
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
  }),
}));
vi.mock("@/server/services/session", () => ({ currentUser: async () => h.user }));
vi.mock("@/server/embedded", () => ({ walletKindFor: async () => "embedded" }));
vi.mock("@/server/passkey", () => ({ passkeyAvailability: async () => ({ available: true, state: { enabled: true, credentials: 1, verified: 1 } }) }));
vi.mock("@/server/payments", () => ({ supabaseRpc: async () => [] }));
vi.mock("@/server/wallet-change", () => ({ walletChangeDeps: () => ({ rpc: async () => [] }) }));
vi.mock("@/server/services/wallet-change", () => ({ sweepDueRecoveries: async () => ({ completed: 0, skipped: 0, failed: 0 }) }));

import { GET as state } from "@/app/api/passkey/reset/state/route";
import { POST as sweep } from "@/app/api/internal/wallet-recovery/complete/route";
import { ResetUnavailable, resetRpc } from "@/server/passkey/reset";

const SECRET = "s".repeat(32);
const sweepReq = () => new Request("https://app.example/api/internal/wallet-recovery/complete", { method: "POST", headers: { authorization: `Bearer ${SECRET}` } });

beforeEach(() => {
  h.code = "PGRST202";
  h.user = { id: "u1" };
  process.env.RECONCILE_SECRET = SECRET;
});

describe("passkey reset before its migration is applied", () => {
  it.each(["42883", "42P01", "PGRST202", "PGRST205"])("%s means unavailable", async (code) => {
    h.code = code;
    await expect(resetRpc("passkey_reset_pending", {})).rejects.toBeInstanceOf(ResetUnavailable);
  });

  it("the Settings state hides the feature instead of failing", async () => {
    const res = await state();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false });
  });

  it("the state route still requires a session", async () => {
    h.user = null;
    expect((await state()).status).toBe(401);
  });

  it("the sweep reports the old shape and stays green", async () => {
    const res = await sweep(sweepReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ completed: 0, skipped: 0, failed: 0 });
  });

  it("any other database error turns the sweep red", async () => {
    h.code = "XX000";
    // the due list itself cannot be read: reported as a failure, not hidden
    const res = await sweep(sweepReq());
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ passkeyReset: { failed: 1 } });
  });
});
