import { describe, expect, it } from "vitest";
import { evaluateSettlement, minimumFor, parseToleranceBps } from "@/lib/invoices/settlement";
import { REQUEST_TOLERANCE_BPS } from "@/lib/invoices/service";

const TARGET = 1_000_000n;

describe("evaluateSettlement (shared by invoices and requests, BigInt base units)", () => {
  it("pays on an exact match", () => {
    expect(evaluateSettlement(TARGET, TARGET, 50)).toMatchObject({ outcome: "paid", excessUsdcBaseUnits: 0n, minimumUsdcBaseUnits: 995_000n, toleranceBps: 50 });
  });
  it("passes at exactly 99.5% and is Underpaid one base unit below", () => {
    expect(evaluateSettlement(TARGET, 995_000n, 50).outcome).toBe("paid");
    expect(evaluateSettlement(TARGET, 994_999n, 50).outcome).toBe("underpaid");
  });
  it("accepts overpayment as Paid and records the excess (no automatic refund)", () => {
    expect(evaluateSettlement(TARGET, 1_250_000n, 50)).toMatchObject({ outcome: "paid", excessUsdcBaseUnits: 250_000n });
  });
  it("rejects zero or invalid verified amounts instead of settling them", () => {
    expect(() => evaluateSettlement(TARGET, 0n, 50)).toThrow(RangeError);
    expect(() => evaluateSettlement(TARGET, -1n, 50)).toThrow(RangeError);
    expect(() => evaluateSettlement(0n, 5n, 50)).toThrow(RangeError);
    expect(() => evaluateSettlement(TARGET, TARGET, 10_001)).toThrow(RangeError);
  });
  it("rounds the minimum UP so rounding never favors the payer", () => {
    expect(minimumFor(1_000_001n, 50)).toBe(995_001n);
    expect(evaluateSettlement(1_000_001n, 995_000n, 50).outcome).toBe("underpaid");
    expect(evaluateSettlement(1_000_001n, 995_001n, 50).outcome).toBe("paid");
    expect(minimumFor(1n, 50)).toBe(1n);
    expect(minimumFor(199n, 50)).toBe(199n);
  });
  it("zero tolerance requires the full target; the largest allowed tolerance (100 bps) never accepts less than 99%", () => {
    expect(evaluateSettlement(TARGET, 999_999n, 0).outcome).toBe("underpaid");
    expect(evaluateSettlement(TARGET, 1n, 100).outcome).toBe("underpaid");
    expect(() => minimumFor(TARGET, 10_000)).toThrow("invalid_tolerance");
  });
  it("payment requests use zero tolerance regardless of the invoice setting", () => {
    expect(REQUEST_TOLERANCE_BPS).toBe(0);
    expect(evaluateSettlement(TARGET, 999_999n, REQUEST_TOLERANCE_BPS).outcome).toBe("underpaid");
  });
  it("handles amounts beyond 2^53 exactly", () => {
    const big = 9_007_199_254_740_993n * 1_000_000n;
    expect(evaluateSettlement(big, minimumFor(big, 50), 50).outcome).toBe("paid");
    expect(evaluateSettlement(big, minimumFor(big, 50) - 1n, 50).outcome).toBe("underpaid");
  });
});

describe("INVOICE_SETTLEMENT_TOLERANCE_BPS parsing", () => {
  it("defaults to 50 and rejects invalid input with a clear message", () => {
    expect(parseToleranceBps(undefined)).toBe(50);
    expect(parseToleranceBps("  ")).toBe(50);
    expect(parseToleranceBps("0")).toBe(0);
    expect(parseToleranceBps("100")).toBe(100);
    expect(() => parseToleranceBps("101")).toThrow("INVOICE_SETTLEMENT_TOLERANCE_BPS must be an integer from 0 to 100");
    expect(() => parseToleranceBps("10000")).toThrow(RangeError);
    for (const bad of ["-5", "0.5", "fifty", "5e1", "1,0"]) expect(() => parseToleranceBps(bad), bad).toThrow(RangeError);
  });
});
