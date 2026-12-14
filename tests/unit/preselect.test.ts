import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { amountBoxMessage, NO_BALANCE_CHOOSE_ANOTHER, reviewEnabled, type PillToken } from "@/lib/payments/amount-box";
import { decideAfterEligibility, decidePreselection, parsePreferredToken, payTokenHref, preselectNote, refreshChosen, type PortfolioRow } from "@/lib/payments/preselect";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WSOL = "So11111111111111111111111111111111111111112";

const row = (over: Partial<PortfolioRow> = {}): PortfolioRow => ({ mint: BONK, symbol: "BONK", spendableBaseUnits: "5000000", spendableText: "50", unsupported: [], ...over });

describe("parsePreferredToken", () => {
  it("accepts a base58 32 byte address", () => {
    expect(parsePreferredToken(BONK)).toBe(BONK);
    expect(parsePreferredToken(WSOL)).toBe(WSOL);
  });
  it("ignores anything else", () => {
    for (const bad of [undefined, null, "", " ", `${BONK} `, ` ${BONK}`, "abc", "0OIl".repeat(10), BONK.slice(0, 20), `${BONK}x`, [BONK], { a: 1 }, "<script>", "../etc", "1".repeat(31)]) {
      expect(parsePreferredToken(bad)).toBeNull();
    }
  });
});

describe("payTokenHref", () => {
  it("is /app/pay?token=<mint>", () => {
    expect(payTokenHref(BONK)).toBe(`/app/pay?token=${BONK}`);
  });
});

describe("decidePreselection", () => {
  it("selects a held, selectable token", () => {
    const r = row();
    expect(decidePreselection(BONK, [row({ mint: WSOL }), r], USDC)).toEqual({ kind: "select", row: r });
  });
  it("keeps the default with no preference or for USDC", () => {
    expect(decidePreselection(null, [row()], USDC)).toEqual({ kind: "none" });
    expect(decidePreselection(USDC, [row({ mint: USDC, symbol: "USDC" })], USDC)).toEqual({ kind: "none" });
  });
  it("falls back with no symbol when the token is not in the portfolio", () => {
    expect(decidePreselection(BONK, [row({ mint: WSOL })], USDC)).toEqual({ kind: "fallback", symbol: null, reason: null });
  });
  it("falls back with the existing reason when the row is inactive", () => {
    const inactive = row({ unsupported: [{ message: "Not enough liquidity." }] });
    expect(decidePreselection(BONK, [inactive], USDC)).toEqual({ kind: "fallback", symbol: "BONK", reason: "Not enough liquidity." });
  });
  it("treats a row with nothing spendable (frozen only) as inactive", () => {
    const d = decidePreselection(BONK, [row({ spendableBaseUnits: "0" })], USDC);
    expect(d).toEqual({ kind: "fallback", symbol: "BONK", reason: "No spendable balance." });
  });
  it("picks the active row when native and wrapped rows share the mint", () => {
    const wrapped = row({ mint: WSOL, symbol: "SOL", unsupported: [{ message: "Wrapped SOL is not supported." }] });
    const native = row({ mint: WSOL, symbol: "SOL" });
    expect(decidePreselection(WSOL, [wrapped, native], USDC)).toEqual({ kind: "select", row: native });
  });
});

describe("preselectNote", () => {
  it("names the token and the reason", () => {
    expect(preselectNote("BONK", "Not enough liquidity.")).toBe("BONK can't be used to pay: Not enough liquidity.");
    expect(preselectNote("BONK", "No executable route")).toBe("BONK can't be used to pay: No executable route.");
  });
  it("has a generic line without a symbol and no em dash", () => {
    expect(preselectNote(null, null)).toBe("That token can't be used to pay.");
    expect(preselectNote("BONK", "x")).not.toContain("\u2014");
  });
});

describe("decideAfterEligibility", () => {
  it("keeps an eligible token", () => {
    expect(decideAfterEligibility([], "eligible")).toEqual({ kind: "keep" });
  });
  it("falls back on a rejection that is not about the amount", () => {
    expect(decideAfterEligibility([{ code: "NO_POOL", message: "No market data found for this token." }], "rejected")).toEqual({ kind: "fallback", reason: "No market data found for this token." });
  });
  it("keeps the token when only the balance is short", () => {
    expect(decideAfterEligibility([{ code: "INSUFFICIENT_BALANCE", message: "Not enough spendable balance." }], "rejected")).toEqual({ kind: "keep" });
  });
});

describe("the shortfall keeps the token", () => {
  const bonk: PillToken = { mint: BONK, symbol: "BONK", decimals: 5, priceUsd: "0.5", imageUrl: null, spendableBaseUnits: "100000", spendableText: "1" };
  it("shows the message and disables Review payment while the token stays chosen", () => {
    const input = { owedUsdcBaseUnits: 5_000_000n, token: bonk, eligibility: "idle" as const, rejectionText: "", usdcMint: USDC };
    expect(amountBoxMessage(input)).toBe(NO_BALANCE_CHOOSE_ANOTHER("BONK"));
    expect(reviewEnabled(input)).toBe(false);
  });
  it("picks up a top up from a fresh portfolio", () => {
    const topped = refreshChosen(bonk, [row({ spendableBaseUnits: "99000000", spendableText: "990" })]);
    expect(topped?.spendableBaseUnits).toBe("99000000");
    expect(topped?.mint).toBe(BONK);
    expect(refreshChosen(null, [row()])).toBeNull();
    expect(refreshChosen(bonk, [])).toBe(bonk);
  });
  it("checkout no longer switches back to USDC on an amount change", () => {
    const src = read("src/features/payments/checkout.tsx");
    expect(src).not.toContain("tokenAfterAmountChange");
    expect(src).not.toContain("Switched back to USDC");
  });
});

describe("Pay page wiring (source level)", () => {
  it("reads and validates the token query and passes it through the form to checkout", () => {
    const page = read("src/app/app/pay/page.tsx");
    expect(page).toContain("parsePreferredToken(q.token)");
    expect(page).toContain("initialToken={token}");
    const form = read("src/features/payments/pay-form.tsx");
    expect(form).toContain("preferredMint: transfer ? null : initialToken");
    expect(form).toContain("setRecipient(null)");
  });
  it("checkout reuses the eligibility endpoint, notes a fallback and refetches on opening the modal", () => {
    const src = read("src/features/payments/checkout.tsx");
    expect(src).toContain("decidePreselection(config.preferredMint");
    expect(src).toContain("preselectNote");
    expect(src).toContain("portfolio.retry?.()");
    expect(src).toContain("setTokenNote(null)");
  });
});

describe("Tokens page Pay button (source level)", () => {
  const src = read("src/features/tokens/token-list.tsx");
  it("links to /app/pay?token=<mint> for active held rows only", () => {
    expect(src).toContain("payTokenHref(t.mint)");
    expect(src).toContain("isActiveRow(t)");
  });
  it("desktop: revealed on row hover and focus within, still focusable, and visible without hover", () => {
    expect(src).toContain('className="group h-16"');
    expect(src).toContain("opacity-0");
    expect(src).toContain("group-hover:opacity-100");
    expect(src).toContain("group-focus-within:opacity-100");
    expect(src).toContain("[@media(hover:none)]:opacity-100");
    expect(src).not.toMatch(/opacity-0[^"`]*(hidden|invisible|tabIndex)/);
  });
  it("phones: tapping a row reveals its Pay button, another row moves it, tapping again hides it", () => {
    expect(src).toContain("aria-expanded={open}");
    expect(src).toContain("setOpenRow(open ? null : key(t))");
  });
  it("Other tokens rows have no Pay button", () => {
    const other = src.slice(src.indexOf("Other tokens\n"));
    expect(other).not.toContain("payTokenHref");
    expect(other).not.toContain(">\n                          Pay");
  });
});
