import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(path.resolve(__dirname, "../..", "src/features/payments/checkout.tsx"), "utf8");

describe("single Review payment button", () => {
  it("has exactly one Review payment button and no per wallet quote buttons", () => {
    expect(src.match(/Review payment/g)?.length).toBe(1);
    expect(src).not.toContain("Get quote with");
    expect(src).not.toContain("Calculate amount with");
    expect(src).not.toMatch(/wallets\.map\(\(w\) => \(\s*<li/);
  });
  it("resolves the wallet automatically or through one labelled select", () => {
    expect(src).toContain("wallets.length === 1 ? wallets[0]");
    expect(src).toContain('htmlFor="pay-wallet"');
    expect(src).toContain("min-h-11");
    expect(src).toContain("wallets.length > 1");
  });
  it("keeps the wallet picker when none is detected and quotes only the chosen wallet", () => {
    expect(src).toContain("wallets.length === 0");
    expect(src).toContain("<WalletPicker");
    expect(src).toContain("getQuote(chosenWallet)");
    expect(src).toContain("disabled={busy !== null || !chosenWallet}");
  });
});
