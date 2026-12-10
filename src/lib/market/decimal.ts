/**
 * Exact decimal arithmetic on bigint with 18 fractional digits. Money and market values are never
 * handled as binary floating point. Inputs beyond 18 fractional digits are truncated toward zero.
 */
export const SCALE_DIGITS = 18;
const ONE = 10n ** BigInt(SCALE_DIGITS);

export type Decimal = bigint; // value * 10^18

const PLAIN = /^(\d+)(?:\.(\d+))?$/;

/** Parses a plain non-negative decimal string. Rejects signs, exponents and anything else. */
export function parseDecimal(input: string | number | null | undefined): Decimal | null {
  if (input === null || input === undefined) return null;
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) return null;
    text = input.toFixed(12);
  } else {
    text = input.trim();
  }
  const m = PLAIN.exec(text);
  if (!m) return null;
  const frac = (m[2] ?? "").slice(0, SCALE_DIGITS).padEnd(SCALE_DIGITS, "0");
  return BigInt(m[1]) * ONE + BigInt(frac);
}

export function fromBaseUnits(units: bigint, decimals: number): Decimal {
  return (units * ONE) / 10n ** BigInt(decimals);
}

export function mul(a: Decimal, b: Decimal): Decimal {
  return (a * b) / ONE;
}

export function div(a: Decimal, b: Decimal): Decimal {
  if (b === 0n) throw new RangeError("division by zero");
  return (a * ONE) / b;
}

export function formatDecimal(value: Decimal, places = 6): string {
  const whole = value / ONE;
  const frac = (value % ONE).toString().padStart(SCALE_DIGITS, "0").slice(0, places);
  return places > 0 ? `${whole}.${frac}` : `${whole}`;
}

export function decimal(whole: number): Decimal {
  return BigInt(whole) * ONE;
}
