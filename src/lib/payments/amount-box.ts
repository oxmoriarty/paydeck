import { tokenAmountForUsdc } from "./estimate";
import { isNativeSolMint, tokenBaseUnitsForUsdc } from "./recipient-gets";

/**
 * Framework free rules for the combined Amount box (amount, token pill, token modal, Review payment).
 * Everything here is a display or enablement decision. The server still checks eligibility, balance
 * and the quote when the order is created.
 */

/** `sendAsIs`: the recipient gets the exact token (no swap), so the amount has no slippage buffer. */
export type SendAsIsOpt = { sendAsIs?: boolean };

export type PillToken = {
  mint: string;
  symbol: string | null;
  decimals: number | null;
  priceUsd: string | null;
  imageUrl: string | null;
  /** Spendable balance in base units at the time the token was loaded or searched. */
  spendableBaseUnits: string;
  /** Comma grouped balance for display. */
  spendableText: string;
};

export type EligibilityState = "idle" | "checking" | "eligible" | "rejected" | "error";

export const NO_BALANCE_CHOOSE_ANOTHER = (symbol: string | null) => `Not enough ${symbol ?? "tokens"}. Choose another token.`;

export const NO_PRICE_SEND_AS_IS = (symbol: string | null) =>
  `No current price for ${symbol ?? "this token"}, so it cannot be sent as is. Choose another token.`;

/**
 * Token base units that cover `owedUsdcBaseUnits`. USDC is a direct transfer, so it needs exactly the
 * USDC amount. Any other token gets the usual estimate with a slippage buffer. Null when the amount or price is unusable.
 */
export function requiredTokenUnits(
  token: { mint: string; decimals: number | null; priceUsd: string | null },
  owedUsdcBaseUnits: bigint | null,
  usdcMint: string,
  opts: SendAsIsOpt = {},
): bigint | null {
  if (owedUsdcBaseUnits === null || owedUsdcBaseUnits <= 0n) return null;
  if (usdcMint && token.mint === usdcMint) return owedUsdcBaseUnits;
  if (token.decimals === null || !token.priceUsd) return null;
  // Send as is: exactly the token amount the fiat amount is worth at the CoinGecko price, with no swap buffer.
  if (opts.sendAsIs) return tokenBaseUnitsForUsdc(owedUsdcBaseUnits, token.priceUsd, token.decimals);
  return tokenAmountForUsdc(owedUsdcBaseUnits, token.priceUsd, token.decimals);
}

/** The pill opens the modal only once there is a valid amount above zero (always true for a fixed invoice amount). */
export function pillEnabled(owedUsdcBaseUnits: bigint | null): boolean {
  return owedUsdcBaseUnits !== null && owedUsdcBaseUnits > 0n;
}

export const ENTER_AMOUNT_FIRST = "Enter an amount first.";
/** How long the "Enter an amount first." hint stays visible, in milliseconds. */
export const AMOUNT_HINT_MS = 2500;

/**
 * What pressing the token pill does. "open" opens the modal, "hint" shows "Enter an amount first."
 * (only when the amount is empty or not above zero), "none" does nothing (for example the portfolio is still loading).
 */
export function pillPressAction(owedUsdcBaseUnits: bigint | null, portfolioReady: boolean): "open" | "hint" | "none" {
  if (!pillEnabled(owedUsdcBaseUnits)) return "hint";
  return portfolioReady ? "open" : "none";
}

/** True when the token's known balance cannot cover the payment. Unknown prices are left to the server. */
export function balanceTooSmall(token: PillToken, owedUsdcBaseUnits: bigint | null, usdcMint: string, opts: SendAsIsOpt = {}): boolean {
  // Native SOL is not a token account. Its balance and the fee reserve are checked by the server.
  if (opts.sendAsIs && isNativeSolMint(token.mint)) return false;
  const need = requiredTokenUnits(token, owedUsdcBaseUnits, usdcMint, opts);
  return need !== null && BigInt(token.spendableBaseUnits) < need;
}

/**
 * Which token the pill shows after the amount changed. A chosen token that can no longer cover the new
 * amount reverts to USDC (the default). Otherwise the choice stays.
 */
export function tokenAfterAmountChange(
  chosen: PillToken | null,
  owedUsdcBaseUnits: bigint | null,
  usdcMint: string,
  opts: SendAsIsOpt = {},
): "keep" | "revert_to_usdc" {
  if (!chosen || chosen.mint === usdcMint) return "keep";
  return balanceTooSmall(chosen, owedUsdcBaseUnits, usdcMint, opts) ? "revert_to_usdc" : "keep";
}

/** Review payment is active only with a valid amount and a selected token that passed the eligibility check. */
export function reviewEnabled(input: {
  owedUsdcBaseUnits: bigint | null;
  token: PillToken | null;
  eligibility: EligibilityState;
  usdcMint: string;
  sendAsIs?: boolean;
}): boolean {
  const { owedUsdcBaseUnits, token, eligibility, usdcMint } = input;
  if (!pillEnabled(owedUsdcBaseUnits) || !token) return false;
  if (balanceTooSmall(token, owedUsdcBaseUnits, usdcMint, { sendAsIs: input.sendAsIs })) return false;
  // Send as is needs a current price to turn the amount into tokens.
  if (input.sendAsIs && token.mint !== usdcMint && requiredTokenUnits(token, owedUsdcBaseUnits, usdcMint, { sendAsIs: true }) === null) return false;
  return eligibility === "eligible";
}

/** The message shown under the box, or null. A short balance wins over the server answer. */
export function amountBoxMessage(input: {
  owedUsdcBaseUnits: bigint | null;
  token: PillToken | null;
  eligibility: EligibilityState;
  rejectionText: string;
  usdcMint: string;
  sendAsIs?: boolean;
}): string | null {
  const { owedUsdcBaseUnits, token, eligibility, rejectionText, usdcMint } = input;
  if (!pillEnabled(owedUsdcBaseUnits) || !token) return null;
  if (input.sendAsIs && token.mint !== usdcMint && requiredTokenUnits(token, owedUsdcBaseUnits, usdcMint, { sendAsIs: true }) === null) return NO_PRICE_SEND_AS_IS(token.symbol);
  if (balanceTooSmall(token, owedUsdcBaseUnits, usdcMint, { sendAsIs: input.sendAsIs })) return NO_BALANCE_CHOOSE_ANOTHER(token.symbol);
  if (eligibility === "rejected" || eligibility === "error") return rejectionText || "This token cannot be used for this payment.";
  return null;
}

/** Currency symbols for the amount label. Mirrors the display map used by the token list. */
export const AMOUNT_CURRENCY_SYMBOL = { USD: "$", EUR: "\u20ac", NGN: "\u20a6" } as const;

/**
 * The default USDC pill token. The logo comes from the user's USDC row when present, otherwise from
 * the CoinGecko identity the server fetched for the USDC mint, so it shows even when the wallet holds no USDC.
 */
export function defaultUsdcToken(
  usdcMint: string,
  row: { imageUrl: string | null; spendableBaseUnits: string; spendableText: string } | undefined,
  serverImageUrl: string | null | undefined,
): PillToken {
  return {
    mint: usdcMint,
    symbol: "USDC",
    decimals: 6,
    priceUsd: "1",
    imageUrl: row?.imageUrl ?? serverImageUrl ?? null,
    spendableBaseUnits: row?.spendableBaseUnits ?? "0",
    spendableText: row?.spendableText ?? "0",
  };
}
