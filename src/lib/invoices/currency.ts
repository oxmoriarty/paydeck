import type { Fiat } from "../market/fx";

/** Minor unit exponent per supported fiat currency (ISO 4217: NGN, USD and EUR all use 2). */
export const CURRENCY_EXPONENT: Record<Fiat, number> = { NGN: 2, USD: 2, EUR: 2 };

/** Largest invoice or request amount in minor units. Keeps arithmetic far from bigint column limits. */
export const MAX_AMOUNT_MINOR = 100_000_000_000n;

/** Parses a user typed major unit amount ("12.50") to minor units. Null for anything ambiguous or out of range. */
export function parseMinor(input: string, currency: Fiat): bigint | null {
  const exp = CURRENCY_EXPONENT[currency];
  const m = /^(\d{1,12})(?:\.(\d{1,12}))?$/.exec(input.trim());
  if (!m) return null;
  const frac = m[2] ?? "";
  if (frac.length > exp) return null;
  const value = BigInt(m[1] + frac.padEnd(exp, "0"));
  return value > 0n && value <= MAX_AMOUNT_MINOR ? value : null;
}

export function formatMinor(minor: string | bigint, currency: Fiat): string {
  const exp = CURRENCY_EXPONENT[currency];
  const s = minor.toString().padStart(exp + 1, "0");
  const whole = s.slice(0, s.length - exp).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${whole}.${s.slice(s.length - exp)} ${currency}`;
}
