import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RECIPIENT_GETS, RECIPIENT_GETS } from "@/lib/account/preferences";
import {
  amountBoxMessage,
  balanceTooSmall,
  NO_PRICE_SEND_AS_IS,
  requiredTokenUnits,
  reviewEnabled,
  tokenAfterAmountChange,
  type PillToken,
} from "@/lib/payments/amount-box";
import { isNativeSolMint, RECIPIENT_GETS_OPTIONS, showRecipientGets, tokenBaseUnitsForUsdc } from "@/lib/payments/recipient-gets";
import { WRAPPED_SOL_MINT } from "@/lib/solana/ata";
import { USDC } from "../fixtures/solana";

const MINT = "BonkBonkBonkBonkBonkBonkBonkBonkBonkBonk1";
const tok = (over: Partial<PillToken> = {}): PillToken => ({ mint: MINT, symbol: "FIX", decimals: 6, priceUsd: "2", imageUrl: null, spendableBaseUnits: "10000000", spendableText: "10", ...over });

describe("Send as is amount conversion", () => {
  it("converts USDC value to the exact token amount at the CoinGecko price, with no slippage buffer", () => {
    // 3 USDC at 2 USD per token is 1.5 tokens
    expect(tokenBaseUnitsForUsdc(3_000_000n, "2", 6)).toBe(1_500_000n);
    // the swap suggestion adds a 1.5 percent buffer, Send as is does not
    expect(requiredTokenUnits(tok(), 3_000_000n, USDC, { sendAsIs: true })).toBe(1_500_000n);
    expect(requiredTokenUnits(tok(), 3_000_000n, USDC)).toBeGreaterThan(1_500_000n);
  });

  it("rounds up so the recipient is never shorted", () => {
    // 1 USDC at 3 USD per token with 6 decimals is 0.333333.. tokens
    expect(tokenBaseUnitsForUsdc(1_000_000n, "3", 6)).toBe(333_334n);
    expect(tokenBaseUnitsForUsdc(1n, "150", 9)).toBe(7n);
  });

  it("handles the decimals of the token, including SOL", () => {
    expect(tokenBaseUnitsForUsdc(150_000_000n, "150", 9)).toBe(1_000_000_000n);
    expect(tokenBaseUnitsForUsdc(5_000_000n, "1", 0)).toBe(5n);
  });

  it("is unusable without a price or amount", () => {
    expect(tokenBaseUnitsForUsdc(1_000_000n, "0", 6)).toBeNull();
    expect(tokenBaseUnitsForUsdc(1_000_000n, "abc", 6)).toBeNull();
    expect(tokenBaseUnitsForUsdc(0n, "2", 6)).toBeNull();
    expect(requiredTokenUnits(tok({ priceUsd: null }), 3_000_000n, USDC, { sendAsIs: true })).toBeNull();
  });

  it("USDC itself is always the exact amount", () => {
    expect(requiredTokenUnits(tok({ mint: USDC, priceUsd: "1" }), 3_000_000n, USDC, { sendAsIs: true })).toBe(3_000_000n);
  });
});

describe("Send as is in the Amount box rules", () => {
  it("blocks Review with a clear message when there is no current price", () => {
    const t = tok({ priceUsd: null });
    expect(reviewEnabled({ owedUsdcBaseUnits: 3_000_000n, token: t, eligibility: "eligible", usdcMint: USDC, sendAsIs: true })).toBe(false);
    expect(amountBoxMessage({ owedUsdcBaseUnits: 3_000_000n, token: t, eligibility: "idle", rejectionText: "", usdcMint: USDC, sendAsIs: true })).toBe(NO_PRICE_SEND_AS_IS("FIX"));
  });

  it("checks the balance against the exact amount, so a balance that covers it but not the swap buffer passes", () => {
    const exactOnly = tok({ spendableBaseUnits: "1500000" });
    expect(balanceTooSmall(exactOnly, 3_000_000n, USDC, { sendAsIs: true })).toBe(false);
    expect(balanceTooSmall(exactOnly, 3_000_000n, USDC)).toBe(true);
    expect(tokenAfterAmountChange(exactOnly, 3_000_000n, USDC, { sendAsIs: true })).toBe("keep");
    expect(tokenAfterAmountChange(exactOnly, 3_000_000n, USDC)).toBe("revert_to_usdc");
    expect(reviewEnabled({ owedUsdcBaseUnits: 3_000_000n, token: exactOnly, eligibility: "eligible", usdcMint: USDC, sendAsIs: true })).toBe(true);
  });

  it("checks native SOL against its spendable balance (lamports less the fee reserve)", () => {
    const empty = tok({ mint: WRAPPED_SOL_MINT, decimals: 9, priceUsd: "150", spendableBaseUnits: "0" });
    expect(isNativeSolMint(empty.mint)).toBe(true);
    expect(balanceTooSmall(empty, 3_000_000n, USDC, { sendAsIs: true })).toBe(true);
    expect(balanceTooSmall(empty, 3_000_000n, USDC)).toBe(true);
    // $3 at $150 is 0.02 SOL.
    const funded = tok({ mint: WRAPPED_SOL_MINT, decimals: 9, priceUsd: "150", spendableBaseUnits: "20000000" });
    expect(balanceTooSmall(funded, 3_000_000n, USDC, { sendAsIs: true })).toBe(false);
  });
});

describe("the choice control", () => {
  it("is shown only for a plain payment in a token other than USDC", () => {
    expect(showRecipientGets({ tokenMint: MINT, usdcMint: USDC, invoice: false })).toBe(true);
    expect(showRecipientGets({ tokenMint: USDC, usdcMint: USDC, invoice: false })).toBe(false);
    expect(showRecipientGets({ tokenMint: null, usdcMint: USDC, invoice: false })).toBe(false);
    expect(showRecipientGets({ tokenMint: MINT, usdcMint: USDC, invoice: true })).toBe(false);
  });

  it("offers Send as is first and defaults to it", () => {
    expect(DEFAULT_RECIPIENT_GETS).toBe("send_as_is");
    expect(RECIPIENT_GETS_OPTIONS.map((o) => o.label)).toEqual(["Send as is", "Convert to USDC"]);
    expect(RECIPIENT_GETS_OPTIONS.map((o) => o.value)).toEqual([...RECIPIENT_GETS]);
  });

  it("checkout renders it under the Amount box from the account default, and never for invoices or guests", () => {
    const src = readFileSync(path.resolve(__dirname, "../../src/features/payments/checkout.tsx"), "utf8");
    expect(src).toContain("config.defaultRecipientGets ?? \"convert_usdc\"");
    expect(src).toContain("showRecipientGets({ tokenMint: token?.mint ?? null, usdcMint: config.usdcMint, invoice: invoiceMode })");
    expect(src).toContain("!config.guest && showRecipientGets");
    const invoiceCheckout = readFileSync(path.resolve(__dirname, "../../src/features/payments/invoice-checkout.tsx"), "utf8");
    expect(invoiceCheckout).not.toContain("defaultRecipientGets");
    const pay = readFileSync(path.resolve(__dirname, "../../src/app/app/pay/page.tsx"), "utf8");
    expect(pay).toContain("recipientGetsDefault(user.id)");
  });

  it("hides the control unless the server says Send as is is available, and never lets the server pick a default", () => {
    const src = readFileSync(path.resolve(__dirname, "../../src/features/payments/checkout.tsx"), "utf8");
    expect(src).toContain("const showChoice = choiceApplies && config.sendAsIsAvailable === true;");
    expect(src).toContain('showChoice ? (recipientChoice ?? config.defaultRecipientGets ?? "convert_usdc") : "convert_usdc"');
    expect(src).toContain("const choiceBody = choiceApplies ? { recipientGets } : {};");
    expect(src).toContain("Send as is isn't available right now. Choose Convert to USDC or try again later.");
    const pay = readFileSync(path.resolve(__dirname, "../../src/app/app/pay/page.tsx"), "utf8");
    expect(pay).toContain("sendAsIsAvailable={await sendAsIsAvailable(user.id)}");
  });

  it("the Send as is review shows the exact token and none of the swap rows", () => {
    const src = readFileSync(path.resolve(__dirname, "../../src/features/payments/checkout.tsx"), "utf8");
    const start = src.indexOf("{!reviewRows && q.sendAsIs && (");
    const end = src.indexOf("{!reviewRows && !q.sendAsIs && (");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = src.slice(start, end);
    expect(block).toContain("Recipient gets</dt>");
    expect(block).toContain("q.sendAsIs.receivedBaseUnits");
    expect(block).toContain('q.sendAsIs.symbol ?? "tokens"');
    for (const swapRow of ["Slippage", "Price impact", "Swap fee", "Route", "Minimum after slippage", "Fee token", "Recipient USDC account", "USDC"]) expect(block).not.toContain(swapRow);
    // The swap cost details are hidden for Send as is too.
    expect(src).toContain("{!reviewRows && !q.direct && !q.sendAsIs && (");
  });

  it("the summary text follows the chosen mode", () => {
    const form = readFileSync(path.resolve(__dirname, "../../src/features/payments/pay-form.tsx"), "utf8");
    expect(form).toContain("Paid straight to this address. The recipient gets the exact token you send.");
    expect(form).toContain("Paid straight to this address. Paying in USDC sends USDC.");
  });

  it("Settings hides the control when the database cannot store it", () => {
    const src = readFileSync(path.resolve(__dirname, "../../src/app/app/settings/page.tsx"), "utf8");
    expect(src).toContain("recipientGetsAvailable");
    expect(src).toContain("{recipientGets && <RecipientGetsPreference");
  });
});
