import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { canOfferRefund } from "@/lib/refunds/eligibility";

const base = { isRecipient: true, accountType: "merchant" as const, hasInvoice: true, confirmed: true, verified: true, refundableBaseUnits: "1000000" };

describe("canOfferRefund", () => {
  it("offers Refund to the merchant recipient of a confirmed, verified, refundable invoice payment", () => {
    expect(canOfferRefund(base)).toBe(true);
  });
  it("never offers Refund to a personal account", () => {
    expect(canOfferRefund({ ...base, accountType: "personal" })).toBe(false);
    expect(canOfferRefund({ ...base, accountType: null })).toBe(false);
  });
  it("never offers Refund for a merchant's Normal Pay payment (no invoice)", () => {
    expect(canOfferRefund({ ...base, hasInvoice: false })).toBe(false);
  });
  it("requires the recipient, a confirmed and verified payment and a refundable amount", () => {
    expect(canOfferRefund({ ...base, isRecipient: false })).toBe(false);
    expect(canOfferRefund({ ...base, confirmed: false })).toBe(false);
    expect(canOfferRefund({ ...base, verified: false })).toBe(false);
    expect(canOfferRefund({ ...base, refundableBaseUnits: "0" })).toBe(false);
  });
});

const state = { stage: "complete", accountType: "merchant" as "merchant" | "personal", invoiceId: null as string | null };
vi.mock("@/server/services/session", () => ({ currentUser: async () => ({ id: "m1" }) }));
vi.mock("@/server/services/onboarding", () => ({ onboardingState: async () => ({ stage: state.stage, accountType: state.accountType }) }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));
vi.mock("@/lib/security/rate-limit", () => ({ checkRateLimits: async () => true, POLICIES: { refundCreate: {} } }));
vi.mock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => ({}) }));
vi.mock("@/server/services/audit", () => ({ recordAudit: async () => {} }));
vi.mock("@/server/payments", () => ({ PaymentsNotConfigured: class extends Error {} }));
vi.mock("@/server/refunds", () => ({
  refundDeps: () => ({
    refunds: {},
    payments: {
      get: async () => ({
        recipient_user_id: "m1",
        invoice_id: state.invoiceId,
        payment_status: "confirmed",
        verification_status: "verified",
        output_mint: "USDC",
      }),
    },
    rpc: {},
    config: { usdcMint: "USDC", usdcTokenProgram: "T" },
  }),
}));

import { POST } from "@/app/api/refunds/route";

const post = () =>
  new Request("https://app.example/api/refunds", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.example" },
    body: JSON.stringify({ paymentReference: "pay_aaaaaaaaaaaaaaaaaaaaaaaa", full: true }),
  });

describe("POST /api/refunds", () => {
  beforeEach(() => {
    state.stage = "complete";
    state.accountType = "merchant";
    state.invoiceId = null;
  });
  it("returns refund_not_allowed for a payment with no invoice", async () => {
    const res = await POST(post());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "refund_not_allowed", message: "Only invoice payments can be refunded." });
  });
  it("returns forbidden for a personal account, before looking at the payment", async () => {
    state.accountType = "personal";
    state.invoiceId = "inv-1";
    expect((await POST(post())).status).toBe(403);
  });
});
