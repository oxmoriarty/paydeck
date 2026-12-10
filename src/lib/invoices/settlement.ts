import { FIAT, fiatToUsd, type Fiat, type UsdRates } from "../market/fx";
import { SCALE_DIGITS } from "../market/decimal";
import { CURRENCY_EXPONENT } from "./currency";

export const USDC_DECIMALS = 6;
const USDC_SCALE = 10n ** BigInt(USDC_DECIMALS);
const BPS = 10_000n;
const SCALE = 10n ** BigInt(SCALE_DIGITS);

/**
 * D-06 (UNRESOLVED, flagged for approval). The most conservative configurable behavior:
 * - 1 USDC is treated as 1 USD (no separate USDC price lookup, so no extra rounding source).
 * - The settlement target is rounded UP to the next USDC base unit (never in the payer's favor).
 * - The default tolerance is 0 bps: the minimum equals the target, so any shortfall is Underpaid.
 * - A non zero tolerance can be configured, bounded to MAX_TOLERANCE_BPS. The minimum is rounded UP.
 */
export const DEFAULT_TOLERANCE_BPS = 0;
export const MAX_TOLERANCE_BPS = 100;

export function parseToleranceBps(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TOLERANCE_BPS;
  if (!/^\d{1,3}$/.test(raw.trim())) throw new RangeError("invalid_tolerance");
  const n = Number(raw);
  if (n < 0 || n > MAX_TOLERANCE_BPS) throw new RangeError("invalid_tolerance");
  return n;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export interface Settlement {
  targetUsdcBaseUnits: bigint;
  minimumUsdcBaseUnits: bigint;
  /** Traceability for the conversion that produced the target. */
  rates: { fetchedAt: number; endpoint: string };
  toleranceBps: number;
}

export function minimumFor(target: bigint, toleranceBps: number): bigint {
  if (toleranceBps < 0 || toleranceBps > MAX_TOLERANCE_BPS) throw new RangeError("invalid_tolerance");
  const min = ceilDiv(target * (BPS - BigInt(toleranceBps)), BPS);
  return min < 1n ? 1n : min > target ? target : min;
}

/** Converts a fiat amount in minor units to the USDC settlement target and minimum. Throws FxUnavailableError on stale rates. */
export function computeSettlement(amountMinor: bigint, currency: Fiat, rates: UsdRates, now: number, toleranceBps: number): Settlement {
  if (!FIAT.includes(currency)) throw new RangeError("unsupported_currency");
  if (amountMinor <= 0n) throw new RangeError("invalid_amount");
  const major = (amountMinor * SCALE) / 10n ** BigInt(CURRENCY_EXPONENT[currency]);
  const usd = fiatToUsd(major, currency, rates, now);
  // usd is scaled by 1e18. Round up to USDC base units (1e6).
  const target = ceilDiv(usd * USDC_SCALE, SCALE);
  const safeTarget = target < 1n ? 1n : target;
  return {
    targetUsdcBaseUnits: safeTarget,
    minimumUsdcBaseUnits: minimumFor(safeTarget, toleranceBps),
    rates: { fetchedAt: rates.fetchedAt, endpoint: rates.endpoint },
    toleranceBps,
  };
}

/** USDC denominated request amount ("12.5") to base units. Null when invalid. */
export function usdcToBaseUnits(input: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(input.trim());
  if (!m) return null;
  const v = BigInt(m[1] + (m[2] ?? "").padEnd(USDC_DECIMALS, "0"));
  return v > 0n ? v : null;
}
