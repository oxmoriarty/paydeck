import { FIAT, fiatToUsd, type Fiat, type UsdRates } from "../market/fx";
import { SCALE_DIGITS } from "../market/decimal";
import { CURRENCY_EXPONENT } from "./currency";

export const USDC_DECIMALS = 6;
const USDC_SCALE = 10n ** BigInt(USDC_DECIMALS);
const BPS = 10_000n;
const SCALE = 10n ** BigInt(SCALE_DIGITS);

/**
 * D-06 (approved 2026-12-15): invoices accept a small shortfall. The minimum acceptable settlement is
 * `target * (10000 - bps) / 10000` in USDC base units (BigInt, rounded UP so the merchant is never
 * short-changed by rounding). The default is 50 bps (99.5%). The tolerance applies to invoices only.
 * Payment requests always require the full target. Underpaid is terminal: no top-up, no automatic refund.
 */
export const DEFAULT_TOLERANCE_BPS = 50;
/**
 * Upper bound for the tolerance setting: 100 bps (1%), the top of the 50 to 100 bps range the D-06 options
 * considered. A larger value is almost certainly a typo and would let nearly any amount settle as Paid.
 */
export const MAX_TOLERANCE_BPS = 100;

/** Parses INVOICE_SETTLEMENT_TOLERANCE_BPS. Empty or unset means the default. Anything else must be an integer in 0..100. */
export function parseToleranceBps(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TOLERANCE_BPS;
  const text = raw.trim();
  if (!/^\d{1,3}$/.test(text) || Number(text) > MAX_TOLERANCE_BPS) {
    throw new RangeError(`INVOICE_SETTLEMENT_TOLERANCE_BPS must be an integer from 0 to ${MAX_TOLERANCE_BPS} (basis points), got "${text.slice(0, 20)}"`);
  }
  return Number(text);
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
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps > MAX_TOLERANCE_BPS) throw new RangeError("invalid_tolerance");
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

export interface SettlementCheck {
  outcome: "paid" | "underpaid";
  expectedUsdcBaseUnits: bigint;
  actualUsdcBaseUnits: bigint;
  toleranceBps: number;
  minimumUsdcBaseUnits: bigint;
  /** Amount above the expected target. Overpayment is accepted as Paid and never refunded automatically. */
  excessUsdcBaseUnits: bigint;
}

/**
 * Shared settlement decision for a verified on-chain USDC amount. `actual` must come from finalized
 * on-chain balances, never from a client or Jupiter reported value. The SQL function `settle_payment`
 * applies the same rule atomically; this function documents and tests it, and builds the evidence record.
 */
export function evaluateSettlement(expected: bigint, actual: bigint, toleranceBps: number): SettlementCheck {
  if (expected <= 0n) throw new RangeError("invalid_expected");
  if (actual <= 0n) throw new RangeError("invalid_actual");
  const minimum = minimumFor(expected, toleranceBps);
  return {
    outcome: actual >= minimum ? "paid" : "underpaid",
    expectedUsdcBaseUnits: expected,
    actualUsdcBaseUnits: actual,
    toleranceBps,
    minimumUsdcBaseUnits: minimum,
    excessUsdcBaseUnits: actual > expected ? actual - expected : 0n,
  };
}
