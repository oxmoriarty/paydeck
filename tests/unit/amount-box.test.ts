import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  amountBoxMessage,
  balanceTooSmall,
  NO_BALANCE_CHOOSE_ANOTHER,
  AMOUNT_HINT_MS,
  ENTER_AMOUNT_FIRST,
  pillEnabled,
  pillPressAction,
  requiredTokenUnits,
  reviewEnabled,
  tokenAfterAmountChange,
  type PillToken,
} from "@/lib/payments/amount-box";
import { INSUFFICIENT_BALANCE_TEXT, rowState } from "@/lib/payments/token-row-state";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

const usdc = (units: string): PillToken => ({ mint: USDC, symbol: "USDC", decimals: 6, priceUsd: "1", imageUrl: null, spendableBaseUnits: units, spendableText: units });
// 1 BONK = 0.5 USD, 5 decimals
const bonk = (units: string): PillToken => ({ mint: BONK, symbol: "BONK", decimals: 5, priceUsd: "0.5", imageUrl: null, spendableBaseUnits: units, spendableText: units });

describe("pillEnabled", () => {
  it("is disabled until a valid amount above zero", () => {
    expect(pillEnabled(null)).toBe(false);
    expect(pillEnabled(0n)).toBe(false);
    expect(pillEnabled(1n)).toBe(true);
  });
});

describe("requiredTokenUnits", () => {
  it("USDC needs exactly the amount, with no slippage buffer", () => {
    expect(requiredTokenUnits(usdc("0"), 5_000_000n, USDC)).toBe(5_000_000n);
  });
  it("another token gets the buffered estimate", () => {
    // 5 USD at 0.5 USD = 10 BONK = 1_000_000 units, plus 1.5 percent.
    expect(requiredTokenUnits(bonk("0"), 5_000_000n, USDC)).toBe(1_015_000n);
  });
  it("is null without an amount or a price", () => {
    expect(requiredTokenUnits(bonk("0"), null, USDC)).toBeNull();
    expect(requiredTokenUnits(bonk("0"), 0n, USDC)).toBeNull();
    expect(requiredTokenUnits({ ...bonk("0"), priceUsd: null }, 5_000_000n, USDC)).toBeNull();
  });
});

describe("balanceTooSmall", () => {
  it("USDC balance equal to the amount is enough", () => {
    expect(balanceTooSmall(usdc("5000000"), 5_000_000n, USDC)).toBe(false);
    expect(balanceTooSmall(usdc("4999999"), 5_000_000n, USDC)).toBe(true);
  });
  it("is false with no amount", () => {
    expect(balanceTooSmall(usdc("0"), null, USDC)).toBe(false);
  });
});

describe("reviewEnabled", () => {
  const base = { owedUsdcBaseUnits: 5_000_000n, usdcMint: USDC };
  it("USDC default: active once the amount is valid and USDC is eligible", () => {
    expect(reviewEnabled({ ...base, token: usdc("9000000"), eligibility: "eligible" })).toBe(true);
  });
  it("is disabled with no amount, no token, or while the check is not eligible", () => {
    expect(reviewEnabled({ ...base, owedUsdcBaseUnits: null, token: usdc("9000000"), eligibility: "eligible" })).toBe(false);
    expect(reviewEnabled({ ...base, token: null, eligibility: "eligible" })).toBe(false);
    for (const eligibility of ["idle", "checking", "rejected", "error"] as const) {
      expect(reviewEnabled({ ...base, token: usdc("9000000"), eligibility })).toBe(false);
    }
  });
  it("is disabled when USDC cannot cover the amount, even if a stale check said eligible", () => {
    expect(reviewEnabled({ ...base, token: usdc("1"), eligibility: "eligible" })).toBe(false);
  });
});

describe("amountBoxMessage", () => {
  const base = { owedUsdcBaseUnits: 5_000_000n, usdcMint: USDC, rejectionText: "No route." };
  it("shows the not enough USDC message when USDC cannot cover the amount", () => {
    expect(amountBoxMessage({ ...base, token: usdc("1"), eligibility: "idle" })).toBe("Not enough USDC. Choose another token.");
    expect(NO_BALANCE_CHOOSE_ANOTHER("USDC")).toBe("Not enough USDC. Choose another token.");
  });
  it("shows the server reason when rejected and nothing when fine or without an amount", () => {
    expect(amountBoxMessage({ ...base, token: bonk("9999999"), eligibility: "rejected" })).toBe("No route.");
    expect(amountBoxMessage({ ...base, token: usdc("9000000"), eligibility: "eligible" })).toBeNull();
    expect(amountBoxMessage({ ...base, owedUsdcBaseUnits: null, token: usdc("0"), eligibility: "idle" })).toBeNull();
  });
});

describe("tokenAfterAmountChange", () => {
  it("keeps USDC and a token that still covers the amount", () => {
    expect(tokenAfterAmountChange(null, 5_000_000n, USDC)).toBe("keep");
    expect(tokenAfterAmountChange(usdc("1"), 5_000_000n, USDC)).toBe("keep");
    expect(tokenAfterAmountChange(bonk("2000000"), 5_000_000n, USDC)).toBe("keep");
  });
  it("reverts to USDC when the chosen token can no longer cover the amount", () => {
    expect(tokenAfterAmountChange(bonk("1000000"), 5_000_000n, USDC)).toBe("revert_to_usdc");
  });
  it("keeps the choice while the amount is cleared", () => {
    expect(tokenAfterAmountChange(bonk("1"), null, USDC)).toBe("keep");
  });
});

describe("rowState with the Normal Pay amount", () => {
  const row = (spendable: string) => ({ mint: BONK, held: true, spendableBaseUnits: spendable, decimals: 5, priceUsd: "0.5", serverReason: null });
  it("a held token too small for the amount is inactive with the balance message", () => {
    expect(rowState(row("1000000"), "5000000", USDC)).toEqual({ selectable: false, reason: INSUFFICIENT_BALANCE_TEXT });
    expect(rowState(row("1015000"), "5000000", USDC)).toEqual({ selectable: true, reason: null });
  });
  it("USDC with a balance 1 percent above the amount is selectable (no buffer)", () => {
    expect(rowState({ ...row("5050000"), mint: USDC, decimals: 6, priceUsd: "1" }, "5000000", USDC).selectable).toBe(true);
  });
});

describe("Amount box source (no DOM environment)", () => {
  const checkout = read("src/features/payments/checkout.tsx");
  const box = read("src/features/payments/amount-box.tsx");
  const modal = read("src/features/tokens/token-modal.tsx");
  const guest = read("src/features/payments/guest-invoice-checkout.tsx");
  it("Normal Pay has no separate token amount field or suggested amount button", () => {
    expect(checkout).not.toContain("Token amount");
    expect(checkout).not.toContain("Use suggested amount");
    expect(checkout).not.toContain('id="amount"');
    expect(checkout).not.toContain("setAmount");
    expect(checkout).not.toContain("Amount to send");
  });
  it("has no currency selector and no MAX chip", () => {
    expect(box).not.toContain("<select");
    expect(box).not.toMatch(/\bMAX\b/i);
  });
  it("the pill is disabled until a valid amount and Review needs the pure rule", () => {
    expect(checkout).toContain("pillEnabled={pillEnabled(owedUsdc)");
    expect(checkout).toContain("disabled={busy !== null || !canReview}");
    expect(box).toContain("aria-disabled={!pillEnabled}");
  });
  it("the token list gets the USDC equivalent of the entered amount", () => {
    expect(checkout).toContain("owedUsdcBaseUnits={owedUsdc === null ? undefined : owedUsdc.toString()}");
    expect(checkout).toContain("fiatToUsdcBaseUnits");
  });
  it("the modal is an accessible dialog with Escape, backdrop, a close button and a focus trap", () => {
    expect(modal).toContain('role="dialog"');
    expect(modal).toContain('aria-modal="true"');
    expect(modal).toContain('"Escape"');
    expect(modal).toContain('"Tab"');
    expect(modal).toContain('aria-label="Close"');
    expect(modal).toMatch(/size-11/);
    expect(modal).toContain("w-full");
  });
  it("choosing a token closes the modal, then the server eligibility check runs", () => {
    expect(checkout).toContain("setModalOpen(false)");
    expect(checkout).toContain("/api/tokens/eligibility");
  });
  it("a guest invoice shows USDC as a fixed pill and cannot open the modal", () => {
    expect(guest).toContain("pillFixed");
    expect(guest).not.toContain("TokenModal");
    expect(guest).not.toContain("TokenSelector");
  });
  it("the /app/tokens page is the redesigned list, not the modal", () => {
    const page = read("src/app/app/tokens/page.tsx");
    expect(page).toContain("<TokenList currency=");
    expect(page).not.toContain("TokenModal");
  });
});

describe("Enter an amount first hint", () => {
  it("shows the hint only when the amount is empty or not above zero", () => {
    expect(pillPressAction(null, true)).toBe("hint");
    expect(pillPressAction(0n, true)).toBe("hint");
    expect(pillPressAction(null, false)).toBe("hint");
  });
  it("opens the modal with a valid amount and does nothing while the portfolio loads", () => {
    expect(pillPressAction(1_000_000n, true)).toBe("open");
    expect(pillPressAction(1_000_000n, false)).toBe("none");
  });
  it("uses the exact text and about 2.5 seconds", () => {
    expect(ENTER_AMOUNT_FIRST).toBe("Enter an amount first.");
    expect(AMOUNT_HINT_MS).toBe(2500);
  });
  it("the pill stays a focusable aria-disabled control, never opens the modal without an amount, and the timer is cleaned up", () => {
    const box = readFileSync(path.join(process.cwd(), "src/features/payments/amount-box.tsx"), "utf8");
    const checkout = readFileSync(path.join(process.cwd(), "src/features/payments/checkout.tsx"), "utf8");
    expect(box).toContain("aria-disabled={!pillEnabled}");
    expect(box).not.toContain(" disabled={!pillEnabled}");
    expect(box).toContain("if (pillEnabled) onPillClick?.()");
    expect(box).toContain('aria-live="polite"');
    expect(box).toContain("clearTimeout(hintTimer.current)");
    expect(box).toContain("setTimeout(() => setHint(false), AMOUNT_HINT_MS)");
    expect(box).toContain('getElementById("amount-input")?.focus()');
    expect(checkout).toContain("hintOnPress={!invoiceMode");
  });
});
