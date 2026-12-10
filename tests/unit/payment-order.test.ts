import { describe, expect, it } from "vitest";
import { toBaseUnits, fromBaseUnitsString } from "@/lib/payments/amount";
import { orderErrorReason, validateOrder, type OrderExpectation } from "@/lib/payments/order";
import { buildQuote } from "@/lib/payments/quote";
import { canTransition, failureText, PAYMENT_STATUSES, TRANSITIONS } from "@/lib/payments/types";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { GAS_PAYER, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const exp: OrderExpectation = { inputMint: WSOL, outputMint: USDC, amount: "100000000", taker: PAYER, recipientWallet: RECIPIENT, usdcTokenProgram: TOKEN_PROGRAM };

describe("validateOrder", () => {
  it("accepts a consistent order", async () => {
    const r = await validateOrder(await orderFixture(), exp);
    expect(r).toMatchObject({ ok: true, lastValidBlockHeight: "400000000", expireAtMs: null });
  });

  it("accepts a gasless order where the taker is a co-signer, and parses RFQ expiry", async () => {
    const r = await validateOrder(await orderFixture({ gasless: true, router: "jupiterz", expireAt: "2026-12-10T12:00:00Z" }), exp);
    expect(r).toMatchObject({ ok: true, expireAtMs: Date.parse("2026-12-10T12:00:00Z") });
  });

  it.each([
    ["different input mint", { inputMint: addr1() }],
    ["different input amount", { inAmount: "99" }],
    ["different taker", { taker: GAS_PAYER }],
    ["zero output", { outAmount: "0" }],
    ["threshold above output", { otherAmountThreshold: "999999999" }],
    ["exact out mode", { swapMode: "ExactOut" }],
  ])("rejects %s", async (_l, over) => {
    expect(await validateOrder(await orderFixture(over), exp)).toEqual({ ok: false, reason: "order_mismatch" });
  });

  it("rejects missing transactions with the router specific reason", async () => {
    expect(await validateOrder(await orderFixture({ transaction: null }), exp)).toEqual({ ok: false, reason: "no_transaction" });
    expect(await validateOrder(await orderFixture({ transaction: "", errorCode: 1 }), exp)).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(await validateOrder(await orderFixture({ transaction: "", errorCode: 2 }), exp)).toEqual({ ok: false, reason: "insufficient_sol" });
    expect(await validateOrder(await orderFixture({ transaction: "", router: "jupiterz", errorCode: 2 }), exp)).toEqual({ ok: false, reason: "recipient_ata_missing" });
    expect(orderErrorReason("metis", 99)).toBe("build_failed");
  });

  it("rejects a transaction the taker is not a signer of, v1 transactions and a bad expiry", async () => {
    const other = await validateOrder(await orderFixture({ taker: null }), { ...exp, taker: GAS_PAYER });
    expect(other).toEqual({ ok: false, reason: "taker_not_signer" });
    expect(await validateOrder(await orderFixture({ transactionVersion: 1 }), exp)).toEqual({ ok: false, reason: "unsupported_transaction" });
    expect(await validateOrder(await orderFixture({ expireAt: "not a date" }), exp)).toEqual({ ok: false, reason: "bad_expiry" });
  });

  it("rejects a transaction that does not touch the recipient's USDC account", async () => {
    const r = await validateOrder(await orderFixture(), { ...exp, recipientWallet: GAS_PAYER });
    expect(r).toEqual({ ok: false, reason: "recipient_ata_not_in_transaction" });
  });
});

function addr1() {
  return GAS_PAYER;
}

describe("buildQuote fee transparency", () => {
  it("itemizes fees and sums sender SOL costs using the dynamic rent value", async () => {
    const q = buildQuote(await orderFixture(), { taker: PAYER, ataExists: false, rentExemptLamports: 2_039_280n });
    expect(q.estimate).toBe(true);
    expect(q.expectedOutputUsdcBaseUnits).toBe("5991920");
    expect(q.minimumOutputUsdcBaseUnits).toBe("5900000");
    expect(q.priceImpactPct).toBe("0.037800");
    expect(q.fee).toMatchObject({ totalBps: 2, mint: WSOL, platformAmountBaseUnits: "20000" });
    expect(q.ata).toMatchObject({ recipientUsdcAccountExists: false, rentLamports: "2039280", senderPays: true });
    expect(q.totalSenderCost.solLamports).toBe(String(5000 + 1000 + 2_039_280));
  });

  it("charges no rent when the ATA exists and does not charge fees paid by another payer", async () => {
    const q = buildQuote(await orderFixture({ gasless: true }), { taker: PAYER, ataExists: true, rentExemptLamports: 2_039_280n });
    expect(q.ata.rentLamports).toBe("0");
    expect(q.network.paidBySender).toBe(false);
    expect(q.totalSenderCost.solLamports).toBe("0");
  });

  it("notes when the fee is denominated in a different token than the input", async () => {
    const q = buildQuote(await orderFixture({ inputMint: "Bonk1111111111111111111111111111111111111111", feeMint: USDC }), { taker: PAYER, ataExists: true, rentExemptLamports: 1n });
    expect(q.fee.note).toContain("different token");
  });
});

describe("amounts", () => {
  it("converts decimal strings to base units without floating point", () => {
    expect(toBaseUnits("1.5", 9)).toBe(1_500_000_000n);
    expect(toBaseUnits("0.000000001", 9)).toBe(1n);
    expect(toBaseUnits("0.0000000001", 9)).toBeNull();
    expect(toBaseUnits("0", 6)).toBeNull();
    expect(toBaseUnits("-1", 6)).toBeNull();
    expect(toBaseUnits("1e3", 6)).toBeNull();
    expect(toBaseUnits("", 6)).toBeNull();
    expect(fromBaseUnitsString("5991920", 6)).toBe("5.99192");
    expect(fromBaseUnitsString("5", 6)).toBe("0.000005");
  });
});

describe("state machine map", () => {
  it("allows only the documented transitions and treats confirmed, failed and expired as terminal", () => {
    expect(canTransition("awaiting_signature", "submitted")).toBe(true);
    expect(canTransition("awaiting_signature", "confirmed")).toBe(false);
    expect(canTransition("initiated", "confirmed")).toBe(false);
    expect(canTransition("submitted", "confirmed")).toBe(true);
    for (const t of ["confirmed", "failed", "expired"] as const) expect(TRANSITIONS[t]).toEqual([]);
    expect(PAYMENT_STATUSES).toHaveLength(8);
  });

  it("has client safe failure text without internals", () => {
    expect(failureText("verification_input_mismatch")).toContain("did not match");
    expect(failureText(null)).toBeNull();
    expect(failureText("whatever")).not.toContain("whatever");
  });
});
