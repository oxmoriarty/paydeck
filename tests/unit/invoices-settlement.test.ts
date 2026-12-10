import { describe, expect, it } from "vitest";
import { formatMinor, parseMinor } from "@/lib/invoices/currency";
import { computeSettlement, minimumFor, parseToleranceBps, usdcToBaseUnits } from "@/lib/invoices/settlement";
import { toPublicInvoice, toRequestView, type InvoiceRow, type PaymentRequestRow } from "@/lib/invoices/types";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import { FxUnavailableError, type UsdRates } from "@/lib/market/fx";
import { issueRecipientReference, verifyRecipientReference } from "@/lib/payments/recipient-ref";
import { canView } from "@/lib/payments/access";
import { guestInvoiceOrderSchema, orderRequestSchema } from "@/lib/payments/schemas";

/** FIXTURE rates, not market data. 1 USD = 1500 NGN = 0.9 EUR. */
const NOW = 1_800_000_000_000;
const rates: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: NOW, endpoint: "fixture" };

describe("currency", () => {
  it("parses major units to minor units without floating point", () => {
    expect(parseMinor("12.5", "USD")).toBe(1250n);
    expect(parseMinor("0.01", "EUR")).toBe(1n);
    expect(parseMinor("1000", "NGN")).toBe(100000n);
  });
  it("rejects ambiguous input", () => {
    for (const bad of ["", "0", "0.00", "-1", "1e3", "1.234", "1,5", "abc", "1.", ".5", "9999999999999"]) expect(parseMinor(bad, "USD"), bad).toBeNull();
  });
  it("formats minor units", () => {
    expect(formatMinor("123456", "USD")).toBe("1,234.56 USD");
    expect(formatMinor("5", "NGN")).toBe("0.05 NGN");
  });
});

describe("settlement target and minimum (D-06 conservative defaults)", () => {
  it("converts at exact arithmetic and rounds the target UP", () => {
    // 100.00 USD is exactly 100 USDC.
    expect(computeSettlement(10000n, "USD", rates, NOW, 0).targetUsdcBaseUnits).toBe(100_000_000n);
    // 1 NGN = 1/1500 USD = 666.666... USDC base units, rounded up to 667.
    expect(computeSettlement(100n, "NGN", rates, NOW, 0).targetUsdcBaseUnits).toBe(667n);
    // 1.00 EUR = 1/0.9 USD = 1.111111... USDC, rounded up.
    expect(computeSettlement(100n, "EUR", rates, NOW, 0).targetUsdcBaseUnits).toBe(1_111_112n);
  });
  it("defaults to the approved 50 bps tolerance (minimum is 99.5% of the target)", () => {
    const s = computeSettlement(2550n, "USD", rates, NOW, parseToleranceBps(undefined));
    expect(s.toleranceBps).toBe(50);
    expect(s.minimumUsdcBaseUnits).toBe((s.targetUsdcBaseUnits * 9950n + 9999n) / 10_000n);
    expect(computeSettlement(2550n, "USD", rates, NOW, 0).minimumUsdcBaseUnits).toBe(s.targetUsdcBaseUnits);
  });
  it("applies a configured tolerance and rounds the minimum UP, never above the target", () => {
    expect(minimumFor(1_000_001n, 50)).toBe(995_001n); // 995000.995 rounds up
    expect(minimumFor(1n, 100)).toBe(1n);
    for (const t of [1n, 7n, 999_999n, 123_456_789n]) {
      const m = minimumFor(t, 100);
      expect(m).toBeGreaterThanOrEqual(1n);
      expect(m).toBeLessThanOrEqual(t);
    }
  });
  it("bounds and validates the configured tolerance", () => {
    expect(parseToleranceBps("")).toBe(50);
    expect(parseToleranceBps(undefined)).toBe(50);
    expect(parseToleranceBps("25")).toBe(25);
    expect(parseToleranceBps("0")).toBe(0);
    expect(parseToleranceBps("100")).toBe(100);
    for (const bad of ["101", "500", "10000", "10001", "-1", "1.5", "abc", "1e2", "0x10", "99999", "100000"]) {
      expect(() => parseToleranceBps(bad), bad).toThrow(/INVOICE_SETTLEMENT_TOLERANCE_BPS/);
    }
    expect(() => minimumFor(100n, 101)).toThrow();
    expect(() => minimumFor(100n, 1.5)).toThrow();
  });
  it("refuses stale rates instead of guessing", () => {
    expect(() => computeSettlement(100n, "USD", rates, NOW + 10 * 60_000, 0)).toThrow(FxUnavailableError);
  });
  it("keeps USDC request amounts exact", () => {
    expect(usdcToBaseUnits("12.5")).toBe(12_500_000n);
    expect(usdcToBaseUnits("0.0000001")).toBeNull();
    expect(usdcToBaseUnits("0")).toBeNull();
  });
});

describe("recipient reference", () => {
  const secret = "a-test-secret-of-sufficient-length";
  const user = "00000000-0000-4000-8000-0000000000b1";
  it("round trips and expires", () => {
    const ref = issueRecipientReference(secret, user, NOW, 60);
    expect(verifyRecipientReference(secret, ref, NOW + 59_000)).toEqual({ userId: user });
    expect(verifyRecipientReference(secret, ref, NOW + 61_000)).toBeNull();
  });
  it("rejects tampering, another secret and malformed input", () => {
    const ref = issueRecipientReference(secret, user, NOW);
    const [head, mac] = ref.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ u: "00000000-0000-4000-8000-0000000000c1", e: 9_999_999_999 })).toString("base64url");
    expect(verifyRecipientReference(secret, `rcp_${forgedBody}.${mac}`, NOW)).toBeNull();
    expect(verifyRecipientReference("another-secret-of-sufficient-length", ref, NOW)).toBeNull();
    for (const bad of ["", "rcp_", "rcp_x", `${head}.`, `${ref}.extra`, "pay_abc.def"]) expect(verifyRecipientReference(secret, bad, NOW), bad).toBeNull();
  });
  it("contains no wallet address", () => {
    const ref = issueRecipientReference(secret, user, NOW);
    expect(Buffer.from(ref.slice(4).split(".")[0], "base64url").toString()).not.toMatch(/wallet/i);
  });
});

describe("request schemas", () => {
  const base = { inputMint: "So11111111111111111111111111111111111111112", inputAmountBaseUnits: "100", idempotencyKey: "idem-key-12345" };
  const rcp = `rcp_${"a".repeat(30)}.${"b".repeat(43)}`;
  it("requires exactly one target and never accepts a wallet or username", () => {
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: rcp }).success).toBe(true);
    expect(orderRequestSchema.safeParse({ ...base }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: rcp, invoiceReference: `inv_${"a".repeat(24)}` }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: rcp, recipientWallet: "x".repeat(40) }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, recipientUsername: "bob" }).success).toBe(false);
  });
  it("guest order accepts only the payer wallet, mint, amount and key", () => {
    const wallet = "11111111111111111111111111111112";
    expect(guestInvoiceOrderSchema.safeParse({ ...base, payerWallet: wallet }).success).toBe(true);
    expect(guestInvoiceOrderSchema.safeParse({ ...base, payerWallet: wallet, merchantWallet: wallet }).success).toBe(false);
  });
});

describe("projections and access", () => {
  const inv: InvoiceRow = {
    id: "internal-id", reference: "inv_x", merchant_user_id: "m", description: "Order 7", amount_minor: "2500", currency_code: "USD",
    settlement_target_usdc_base_units: "25000000", minimum_settlement_usdc_base_units: "25000000", status: "open",
    expires_at: new Date(NOW + 60_000).toISOString(), consumed_by_payment_id: null, created_at: "", merchant_username: "shop",
    business_name: "Shop Ltd", merchant_wallet: "WalletSecretAddress",
  };
  it("public invoice hides wallet, account identity and ids", () => {
    const v = toPublicInvoice(inv, NOW);
    const text = JSON.stringify(v);
    expect(text).not.toContain("WalletSecretAddress");
    expect(text).not.toContain("internal-id");
    expect(text).not.toContain("shop\"");
    expect(v).toMatchObject({ merchantName: "Shop Ltd", payable: true, statusLabel: "Awaiting payment" });
  });
  it("shows an unexpired-in-db but past-expiry open invoice as Expired and not payable", () => {
    expect(toPublicInvoice({ ...inv, expires_at: new Date(NOW - 1).toISOString() }, NOW)).toMatchObject({ status: "expired", payable: false });
  });
  it("only an open invoice is payable", () => {
    for (const s of ["processing", "paid", "underpaid", "cancelled", "expired", "draft"] as const) expect(toPublicInvoice({ ...inv, status: s }, NOW).payable).toBe(false);
  });
  it("request view omits the wallet and ids", () => {
    const r: PaymentRequestRow = {
      id: "i", reference: "req_x", requester_user_id: "u", payer_username: null, amount_value: "12.500000000000000000", currency_code: "USD",
      amount_mode: "fiat", description: null, expires_at: new Date(NOW + 1000).toISOString(), status: "pending", created_at: "",
      requester_username: "alice", requester_display_name: null, requester_wallet: "WalletSecretAddress",
    };
    const v = toRequestView(r, NOW);
    expect(JSON.stringify(v)).not.toContain("WalletSecretAddress");
    expect(v.amount).toBe("12.5");
  });
  it("guest payments are readable by reference, account payments only by participants", () => {
    expect(canView({ payer_user_id: null, recipient_user_id: "m" }, null)).toBe(true);
    expect(canView({ payer_user_id: "p", recipient_user_id: "m" }, null)).toBe(false);
    expect(canView({ payer_user_id: "p", recipient_user_id: "m" }, "x")).toBe(false);
    expect(canView({ payer_user_id: "p", recipient_user_id: "m" }, "m")).toBe(true);
    expect(canView({ payer_user_id: "p", recipient_user_id: "m" }, "p")).toBe(true);
  });
});

import { fiatToUsdcBaseUnits, tokenAmountForUsdc } from "@/lib/payments/estimate";

describe("client side estimates", () => {
  it("suggests a token amount rounded up with a small buffer", () => {
    // 5 USDC at $100 per token, 9 decimals: 0.05 tokens = 50,000,000 base units, plus 1.5%.
    expect(tokenAmountForUsdc(5_000_000n, "100", 9)).toBe(50_750_000n);
    expect(tokenAmountForUsdc(5_000_000n, "100", 9, 0)).toBe(50_000_000n);
  });
  it("returns null for an unusable price", () => {
    for (const p of ["0", "abc", "-1", ""]) expect(tokenAmountForUsdc(5_000_000n, p, 9), p).toBeNull();
  });
  it("converts fiat to USDC base units, rounded up", () => {
    expect(fiatToUsdcBaseUnits("7500", "1500")).toBe(5_000_000n);
    expect(fiatToUsdcBaseUnits("1", "1500")).toBe(667n);
    expect(fiatToUsdcBaseUnits("0", "1")).toBeNull();
  });
});
