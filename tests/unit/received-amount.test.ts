import { describe, expect, it } from "vitest";
import { isUsdcOutput, receivedAmountText, sumUsdcOutputs } from "@/lib/format/received-amount";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("received amount formatting", () => {
  it("treats a missing output_mint as USDC (database without the migration)", () => {
    expect(isUsdcOutput({}, USDC)).toBe(true);
    expect(isUsdcOutput({ output_mint: null }, USDC)).toBe(true);
    expect(receivedAmountText("2500000", {}, USDC)).toBe("2.50 USDC");
  });

  it("formats a USDC output as USDC", () => {
    expect(receivedAmountText("1000000", { output_mint: USDC }, USDC)).toBe("1.00 USDC");
  });

  it("formats another token by its own decimals and symbol", () => {
    expect(receivedAmountText("1500000000", { output_mint: BONK, output_symbol: "BONK", output_decimals: 5 }, USDC)).toBe("15000 BONK");
    expect(receivedAmountText("1500000000", { output_mint: BONK, output_symbol: null, output_decimals: 9 }, USDC)).toBe("1.5 tokens");
  });

  it("never calls an unknown token USDC", () => {
    const text = receivedAmountText("1500000", { output_mint: BONK }, USDC);
    expect(text).not.toContain("USDC");
    expect(text).toContain("1500000 base units");
  });

  it("returns an empty string without an amount", () => {
    expect(receivedAmountText(null, {}, USDC)).toBe("");
  });

  it("sums only USDC outputs", () => {
    const items = [
      { amount: "1000000" },
      { amount: "2000000", output_mint: USDC },
      { amount: "999999999", output_mint: BONK, output_decimals: 5 },
      { amount: null, output_mint: USDC },
      { amount: "x" },
    ];
    expect(sumUsdcOutputs(items, USDC)).toBe("3000000");
  });
});
