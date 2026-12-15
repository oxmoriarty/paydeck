import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { receivedDisplay } from "@/lib/account/currency-display";
import { usdcTwoDecimals } from "@/lib/format/usdc";
import { parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";

const NOW = 1_000_000;
const rates = (ngn: string): UsdRates => ({
  perUsd: { USD: parseDecimal("1")!, NGN: parseDecimal(ngn)!, EUR: parseDecimal("0.9")! },
  fetchedAt: NOW,
  endpoint: "/exchange_rates",
});
const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");

describe("receivedDisplay", () => {
  it("shows the preferred currency with symbol, grouping and two decimals", () => {
    expect(receivedDisplay("12400583", "USD", rates("1"), NOW)).toEqual({ value: "$12.40", sub: "12.40 USDC" });
    expect(receivedDisplay("1000000", "NGN", rates("1415.11"), NOW)).toEqual({ value: "\u20a61,415.11", sub: "1.00 USDC" });
    expect(receivedDisplay("1234567000", "USD", rates("1"), NOW).value).toBe("$1,234.57");
  });

  it("rounds half up to the nearest cent, never always up", () => {
    expect(receivedDisplay("12345000", "USD", rates("1"), NOW).value).toBe("$12.35");
    expect(receivedDisplay("12344999", "USD", rates("1"), NOW).value).toBe("$12.34");
    expect(receivedDisplay("12341000", "USD", rates("1"), NOW).value).toBe("$12.34");
  });

  it("shows zero as two decimals", () => {
    expect(receivedDisplay("0", "EUR", rates("1"), NOW)).toEqual({ value: "\u20ac0.00", sub: "0.00 USDC" });
  });

  it("falls back to USDC with a Rates unavailable line when rates are missing or stale", () => {
    expect(receivedDisplay("12400583", "NGN", null, NOW)).toEqual({ value: "12.40 USDC", sub: "Rates unavailable" });
    expect(receivedDisplay("12400583", "NGN", rates("1500"), NOW + 10 * 86_400_000)).toEqual({ value: "12.40 USDC", sub: "Rates unavailable" });
  });
});

describe("usdcTwoDecimals", () => {
  it("shortens to two decimals with half up rounding and grouping", () => {
    expect(usdcTwoDecimals("12400583")).toBe("12.40 USDC");
    expect(usdcTwoDecimals("12345000")).toBe("12.35 USDC");
    expect(usdcTwoDecimals("12344999")).toBe("12.34 USDC");
    expect(usdcTwoDecimals("1234567890000")).toBe("1,234,567.89 USDC");
    expect(usdcTwoDecimals("abc")).toBeNull();
  });
});

describe("sales card source", () => {
  const list = read("src/features/sales/sales-list.tsx");
  it("keeps the value on one line with tabular numbers and a responsive size", () => {
    const line = list.split("\n").find((l) => l.includes("{c.value}"))!;
    expect(line).toContain("whitespace-nowrap");
    expect(line).toContain("tabular-nums");
    expect(line).toMatch(/min-\[400px\]:text-|lg:text-/);
  });
  it("uses the two decimal USDC text in the table", () => {
    expect(list).toContain("usdcTwoDecimals(i.received_usdc_base_units)");
  });
});
