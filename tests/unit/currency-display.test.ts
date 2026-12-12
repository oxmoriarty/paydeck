import { describe, expect, it } from "vitest";
import { invoiceAmountView, invoiceEstimate, sumUsdcUnits, usdcToPreferred, ESTIMATE_LABEL } from "@/lib/account/currency-display";
import { loginRedirectFor } from "@/lib/auth/return-to";
import { parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";

const NOW = 1_000_000;
const rates: UsdRates = {
  perUsd: { USD: parseDecimal("1")!, NGN: parseDecimal("1500")!, EUR: parseDecimal("0.9")! },
  fetchedAt: NOW,
  endpoint: "/exchange_rates",
};
const inv = { amountMinor: "15000000", currency: "NGN" as const, settlementTargetUsdcBaseUnits: "100000000" };

describe("invoice amount view", () => {
  it("a guest sees the invoice currency and the USDC to pay, with no estimate", () => {
    const v = invoiceAmountView(inv, null, rates, NOW);
    expect(v.billed).toBe("150,000.00 NGN");
    expect(v.usdcDue).toBe("100.00 USDC");
    expect(v.estimate).toBeNull();
  });
  it("a signed in payer in another currency sees a labelled estimate, billed amount unchanged", () => {
    const v = invoiceAmountView(inv, "USD", rates, NOW);
    expect(v.billed).toBe("150,000.00 NGN");
    expect(v.estimate?.label).toBe(ESTIMATE_LABEL);
    expect(v.estimate?.label).toMatch(/informational only/);
    expect(v.estimate?.text).toBe("$100.00 USD");
  });
  it("the billed amount and USDC due never depend on the viewer", () => {
    const a = invoiceAmountView(inv, null, rates, NOW);
    const b = invoiceAmountView(inv, "EUR", rates, NOW);
    expect([b.billed, b.usdcDue]).toEqual([a.billed, a.usdcDue]);
  });
  it("same currency gives no estimate", () => {
    expect(invoiceAmountView(inv, "NGN", rates, NOW).estimate).toBeNull();
  });
  it("missing or stale rates give no estimate instead of a wrong one", () => {
    expect(invoiceAmountView(inv, "USD", null, NOW).estimate).toBeNull();
    expect(invoiceEstimate(inv.amountMinor, "NGN", "USD", rates, NOW + 24 * 3600_000)).toBeNull();
  });
  it("rejects malformed minor amounts", () => {
    expect(invoiceEstimate("12.5", "NGN", "USD", rates, NOW)).toBeNull();
  });
});

describe("USDC to preferred currency", () => {
  it("converts and formats in the preferred currency", () => {
    expect(usdcToPreferred("2500000", "USD", rates, NOW)).toBe("$2.50 USD");
    expect(usdcToPreferred("1000000", "NGN", rates, NOW)).toContain("NGN");
  });
  it("returns null without rates or for bad input", () => {
    expect(usdcToPreferred("1000000", "USD", null, NOW)).toBeNull();
    expect(usdcToPreferred("abc", "USD", rates, NOW)).toBeNull();
  });
  it("sums only valid unit strings", () => {
    expect(sumUsdcUnits(["1000000", null, undefined, "x", "2500000"])).toBe("3500000");
  });
});

describe("login redirect for signed in visitors", () => {
  it("forwards to a validated destination", () => {
    expect(loginRedirectFor(true, "/app/pay?to=alice")).toBe("/app/pay?to=alice");
    expect(loginRedirectFor(true, "/i/inv_" + "a".repeat(24))).toBe("/i/inv_" + "a".repeat(24));
  });
  it("collapses external and malformed destinations to the default", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/app/%2e%2e", "javascript:alert(1)", undefined, ["/app"]]) {
      expect(loginRedirectFor(true, bad), String(bad)).toBe("/app");
    }
  });
  it("does not redirect signed out visitors or a failed sign in link", () => {
    expect(loginRedirectFor(false, "/app/pay")).toBeNull();
    expect(loginRedirectFor(true, "/app/pay", true)).toBeNull();
  });
});
