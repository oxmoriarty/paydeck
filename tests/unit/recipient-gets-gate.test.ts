import { beforeEach, describe, expect, it, vi } from "vitest";
import { gateRecipientGets } from "@/lib/payments/recipient-gets-gate";

describe("gateRecipientGets", () => {
  it("keeps Send as is when the migration is applied", async () => {
    expect(await gateRecipientGets("send_as_is", async () => true)).toEqual({ ok: true, recipientGets: "send_as_is" });
  });

  it("refuses instead of converting to USDC when Send as is is not available", async () => {
    expect(await gateRecipientGets("send_as_is", async () => false)).toEqual({ ok: false });
  });

  it("does not probe for convert_usdc or an absent choice", async () => {
    const probe = vi.fn(async () => false);
    expect(await gateRecipientGets("convert_usdc", probe)).toEqual({ ok: true, recipientGets: "convert_usdc" });
    expect(await gateRecipientGets(undefined, probe)).toEqual({ ok: true, recipientGets: undefined });
    expect(probe).not.toHaveBeenCalled();
  });
});

describe("order route without the migration", () => {
  const state = { available: false, seen: null as unknown };
  beforeEach(() => {
    state.available = false;
    state.seen = null;
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    vi.doMock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));
    vi.doMock("@/server/services/session", () => ({ currentUser: async () => ({ id: "u1" }) }));
    vi.doMock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => ({ hit: async () => true }) }));
    vi.doMock("@/lib/security/rate-limit", () => ({ checkRateLimits: async () => true, POLICIES: { paymentOrder: {} } }));
    vi.doMock("@/server/invoices", () => ({ targetDeps: () => ({}) }));
    vi.doMock("@/server/account", () => ({ sendAsIsAvailable: async () => state.available, verifiedWalletName: async () => null }));
    vi.doMock("@/server/payments", () => ({
      PaymentsNotConfigured: class extends Error {},
      walletForUser: async () => ({ userId: "u1", wallet: "W" }),
    }));
    vi.doMock("@/lib/payments/targets", () => ({
      createTargetOrder: async (_d: unknown, input: unknown) => {
        state.seen = input;
        return { ok: false, status: 422, error: "stop", message: "stop" };
      },
    }));
  });

  const ADDR = "11111111111111111111111111111112";
  const body = (extra: object) => ({
    recipientReference: `rcp_${"a".repeat(24)}.${"b".repeat(24)}`,
    inputMint: ADDR,
    inputAmountBaseUnits: "1000",
    idempotencyKey: "idem-key-12345",
    ...extra,
  });
  const call = async (b: object) => {
    const { POST } = await import("@/app/api/payments/order/route");
    return POST(new Request("https://app.example/api/payments/order", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.example" }, body: JSON.stringify(b) }));
  };

  it("returns 409 send_as_is_unavailable and builds nothing when a client asks for send_as_is", async () => {
    const res = await call(body({ recipientGets: "send_as_is" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("send_as_is_unavailable");
    expect(state.seen).toBeNull();
  });

  it("still builds a convert_usdc order when asked for it", async () => {
    await call(body({ recipientGets: "convert_usdc" }));
    expect(state.seen).toMatchObject({ recipientGets: "convert_usdc" });
  });

  it("passes send_as_is through once the migration is applied", async () => {
    state.available = true;
    await call(body({ recipientGets: "send_as_is" }));
    expect(state.seen).toMatchObject({ recipientGets: "send_as_is" });
  });

  it("refuses a transfer request with references or a memo, with the same code", async () => {
    const res = await call({ ...body({ recipientGets: "send_as_is", memo: "hi" }), recipientReference: undefined, addressReference: `adr_${"a".repeat(24)}.${"b".repeat(24)}` });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("send_as_is_unavailable");
    expect(state.seen).toBeNull();
  });
});
