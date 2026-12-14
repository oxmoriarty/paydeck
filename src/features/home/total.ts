import { SCALE_DIGITS, parseDecimal } from "@/lib/market/decimal";
import { AMOUNT_CURRENCY_SYMBOL } from "@/lib/payments/amount-box";

const UNIT_PER_CENT = 10n ** BigInt(SCALE_DIGITS - 2);

/**
 * The summed value of the listed tokens in the account's currency, exact (no floating point), truncated to the cent.
 * Null when any row has no usable value, so a wrong total is never shown.
 */
export function portfolioTotal(rows: { fiatValue?: string }[], currency: keyof typeof AMOUNT_CURRENCY_SYMBOL): string | null {
  let sum = 0n;
  for (const r of rows) {
    const v = parseDecimal(r.fiatValue);
    if (v === null) return null;
    sum += v;
  }
  const cents = (sum / UNIT_PER_CENT).toString().padStart(3, "0");
  const whole = cents.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${AMOUNT_CURRENCY_SYMBOL[currency]}${whole}.${cents.slice(-2)}`;
}
