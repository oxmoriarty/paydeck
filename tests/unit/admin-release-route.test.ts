import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

const state = {
  user: null as { id: string } | null,
  admins: new Set<string>(),
  calls: [] as string[],
  releaseArgs: null as Record<string, unknown> | null,
  rpcDown: false,
  tx: "failed" as "failed" | "success" | "missing",
  outcome: { outcome: "released", invoice_status: "open" } as Record<string, unknown>,
};
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/server/payments", () => ({
  PaymentsNotConfigured: class extends Error {},
  paymentDeps: () => ({
    rpc: {
      getFinalizedTransaction: async (sig: string) => {
        if (state.rpcDown) {
          const { RpcError } = await import("@/lib/solana/rpc");
          throw new RpcError("unavailable");
        }
        if (state.tx === "missing") return null;
        return { slot: 5, meta: { err: state.tx === "failed" ? { InstructionError: [0, "Custom"] } : null }, transaction: { signatures: [sig] } };
      },
      getSignatureStatus: async () => ({ confirmationStatus: "finalized", err: state.tx === "failed" ? { InstructionError: [0, "Custom"] } : null }),
    },
  }),
  supabaseRpc: async (fn: string, args: Record<string, unknown>) => {
    state.calls.push(fn);
    if (fn === "is_payment_admin") return state.admins.has(String(args.p_user));
    if (fn === "admin_review_detail") return { payment: { reference: "r", status: "requires_review", signature: "SIG1", updated_at: "2026-12-22T10:00:00.123456+00:00" } };
    if (fn === "admin_release_failed_invoice") {
      state.releaseArgs = args;
      return state.outcome;
    }
    throw new Error(`unexpected ${fn}`);
  },
}));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));

import { POST as release } from "@/app/api/admin/review/[reference]/release/route";
import { setAdminLimitStoreForTests } from "@/server/admin/guard";
import { MemoryAdminLimitStore } from "@/lib/security/admin-rate-limit";

const ref = "pay_" + "a".repeat(24);
const ctx = { params: Promise.resolve({ reference: ref }) };
const post = (body: unknown, origin = "https://app.example") =>
  new Request("https://app.example/x", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
const body = { reason: "Explorer shows the transaction failed." };

beforeEach(() => {
  state.user = null;
  state.admins = new Set(["admin-1"]);
  state.calls = [];
  setAdminLimitStoreForTests(new MemoryAdminLimitStore());
  // These tests exercise authorization and validation with many calls. Limit behavior has its own tests.
  for (const k of ["READ", "EVIDENCE", "MODIFY", "RELEASE", "PREAUTH_IP"]) process.env[`ADMIN_RATE_LIMIT_${k}_PER_MIN`] = "1000";
  state.releaseArgs = null;
  state.rpcDown = false;
  state.tx = "failed";
  state.outcome = { outcome: "released", invoice_status: "open" };
});

describe("POST /api/admin/review/[reference]/release", () => {
  it("anonymous users and signed in non admins get 404 and no release function runs", async () => {
    expect((await release(post(body), ctx)).status).toBe(404);
    state.user = { id: "merchant-1" };
    expect((await release(post(body), ctx)).status).toBe(404);
    expect(state.calls.every((c) => c === "is_payment_admin")).toBe(true);
  });

  it("refuses cross site requests, a missing or short reason and unknown fields", async () => {
    state.user = { id: "admin-1" };
    expect((await release(post(body, "https://evil.example"), ctx)).status).toBe(403);
    expect((await release(post({}), ctx)).status).toBe(400);
    expect((await release(post({ reason: "short" }), ctx)).status).toBe(400);
    expect((await release(post({ ...body, status: "paid" }), ctx)).status).toBe(400);
    expect((await release(post({ ...body, invoiceStatus: "paid" }), ctx)).status).toBe(400);
    expect(state.releaseArgs).toBeNull();
  });

  it("an admin release sends backend gathered evidence, never client evidence, and reports the result", async () => {
    state.user = { id: "admin-1" };
    const res = await release(post(body), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, outcome: "released", invoiceStatus: "open" });
    expect(state.releaseArgs).toMatchObject({
      p_signature: "SIG1",
      p_expected_version: "2026-12-22T10:00:00.123456+00:00",
      p_evidence: { conclusive: true, commitment: "finalized", signature: "SIG1", slot: 5 },
    });
  });

  it("RPC timeout is not a failure: the database is told the evidence is not conclusive and the route answers 503 when it rejects", async () => {
    state.user = { id: "admin-1" };
    state.rpcDown = true;
    state.outcome = { outcome: "rejected", reason: "evidence_rpc_unavailable" };
    const res = await release(post(body), ctx);
    expect(res.status).toBe(503);
    expect(state.releaseArgs).toMatchObject({ p_evidence: { conclusive: false, reason: "rpc_unavailable" } });
  });

  it("a missing or successful transaction is not conclusive and answers 409", async () => {
    state.user = { id: "admin-1" };
    for (const tx of ["missing", "success"] as const) {
      state.tx = tx;
      state.outcome = { outcome: "rejected", reason: tx === "missing" ? "evidence_not_finalized_or_unavailable" : "evidence_tx_succeeded" };
      expect((await release(post(body), ctx)).status).toBe(409);
      expect(state.releaseArgs).toMatchObject({ p_evidence: { conclusive: false } });
    }
  });

  it("a duplicate release is reported as already released", async () => {
    state.user = { id: "admin-1" };
    state.outcome = { outcome: "already_released", invoice_status: "open" };
    expect(await (await release(post(body), ctx)).json()).toMatchObject({ ok: true, outcome: "already_released" });
  });

  it("unknown payments answer 404", async () => {
    state.user = { id: "admin-1" };
    state.outcome = { outcome: "not_found" };
    expect((await release(post(body), ctx)).status).toBe(404);
  });
});
