import { div, mul, parseDecimal, SCALE_DIGITS } from "../market/decimal";

/**
 * Client side ESTIMATES used to suggest an input token amount. They are never authoritative: the
 * server enforces the invoice or request minimum against the real Jupiter quote.
 */
const ONE = 10n ** BigInt(SCALE_DIGITS);

/** Extra input so normal slippage and fees do not leave a payment just below the minimum. A UI default, not a product rule. */
export const SUGGESTION_BUFFER_BPS = 150;

/** Input token base units (rounded up, plus buffer) worth `usdcBaseUnits` at `priceUsd`. Null when the price is unusable. */
export function tokenAmountForUsdc(usdcBaseUnits: bigint, priceUsd: string, tokenDecimals: number, bufferBps = SUGGESTION_BUFFER_BPS): bigint | null {
  const price = parseDecimal(priceUsd);
  if (price === null || price === 0n || usdcBaseUnits <= 0n) return null;
  const usd = (usdcBaseUnits * ONE) / 10n ** 6n;
  const tokens = div(usd, price);
  const base = (tokens * 10n ** BigInt(tokenDecimals) + ONE - 1n) / ONE;
  const buffered = (base * (10_000n + BigInt(bufferBps)) + 9_999n) / 10_000n;
  return buffered > 0n ? buffered : null;
}

/** A major unit fiat amount ("5000") to USDC base units (rounded up) using USD to fiat rates ("1", "1500"). */
export function fiatToUsdcBaseUnits(amount: string, perUsd: string): bigint | null {
  const a = parseDecimal(amount);
  const r = parseDecimal(perUsd);
  if (a === null || r === null || r === 0n || a === 0n) return null;
  const usd = div(a, r);
  const base = (mul(usd, 10n ** 6n * ONE) + ONE - 1n) / ONE;
  return base > 0n ? base : null;
}
