import { CURRENCY_EXPONENT, formatMinor } from "../invoices/currency";
import { formatDecimal, fromBaseUnits, parseDecimal, type Decimal } from "../market/decimal";
import { FxUnavailableError, fiatToUsd, usdToFiat, type Fiat, type UsdRates } from "../market/fx";
import { groupWhole, usdcTwoDecimals } from "../format/usdc";
import { CURRENCY_SYMBOL, formatFiat } from "../market/portfolio";

/**
 * Framework free display rules for the account's preferred currency (Decision 1).
 *
 * An invoice keeps the currency its creator chose. That amount is the only billed amount. A signed in
 * payer who prefers another currency also sees an estimate, labelled as an estimate and never used for
 * billing, settlement or records. A guest has no preference and sees the invoice currency plus the USDC to pay.
 */

export const ESTIMATE_LABEL = "Estimate in your currency (informational only, not the billed amount)";

const USDC_DECIMALS = 6;

export interface InvoiceAmountView {
  /** The amount the creator set, in the creator's currency. Authoritative. */
  billed: string;
  /** The USDC the payer sends to settle the invoice. */
  usdcDue: string;
  /** Present only for a signed in payer whose preferred currency differs and usable rates exist. */
  estimate: { label: string; text: string } | null;
}

function usdcText(units: string): string {
  return `${formatDecimalPlaces(fromBaseUnits(BigInt(units), USDC_DECIMALS))} USDC`;
}

function formatDecimalPlaces(v: Decimal): string {
  const text = (v / 10n ** 12n).toString().padStart(7, "0");
  return `${text.slice(0, -6)}.${text.slice(-6).slice(0, 2)}`;
}

/** USDC base units to a preferred currency value. USDC is treated as 1 USD, so this is an estimate. */
export function usdcToPreferred(units: string, currency: Fiat, rates: UsdRates | null, now: number): string | null {
  if (!rates || !/^\d{1,30}$/.test(units)) return null;
  try {
    return formatFiat(usdToFiat(fromBaseUnits(BigInt(units), USDC_DECIMALS), currency, rates, now), currency);
  } catch (e) {
    if (e instanceof FxUnavailableError) return null;
    throw e;
  }
}

/** Invoice amount in minor units to an estimate in another currency. Null when same currency or rates unusable. */
export function invoiceEstimate(amountMinor: string, from: Fiat, to: Fiat, rates: UsdRates | null, now: number): string | null {
  if (from === to || !rates || !/^\d{1,30}$/.test(amountMinor)) return null;
  try {
    const exp = CURRENCY_EXPONENT[from];
    const padded = amountMinor.padStart(exp + 1, "0");
    const major = parseDecimal(`${padded.slice(0, padded.length - exp)}.${padded.slice(padded.length - exp)}`);
    if (major === null) return null;
    return formatFiat(usdToFiat(fiatToUsd(major, from, rates, now), to, rates, now), to);
  } catch (e) {
    if (e instanceof FxUnavailableError) return null;
    throw e;
  }
}

/**
 * What a viewer sees for an invoice amount. `preferred` is null for a guest.
 * The billed text and the USDC due never depend on the viewer.
 */
export function invoiceAmountView(
  inv: { amountMinor: string; currency: Fiat; settlementTargetUsdcBaseUnits: string },
  preferred: Fiat | null,
  rates: UsdRates | null,
  now: number,
): InvoiceAmountView {
  const text = preferred ? invoiceEstimate(inv.amountMinor, inv.currency, preferred, rates, now) : null;
  return {
    billed: formatMinor(inv.amountMinor, inv.currency),
    usdcDue: usdcText(inv.settlementTargetUsdcBaseUnits),
    estimate: text ? { label: ESTIMATE_LABEL, text } : null,
  };
}

/** Sum of received USDC (base units, as strings) for confirmed received activity. */
export function sumUsdcUnits(values: (string | null | undefined)[]): string {
  let total = 0n;
  for (const v of values) if (v && /^\d{1,30}$/.test(v)) total += BigInt(v);
  return total.toString();
}


export interface ReceivedDisplay {
  /** Main value: the preferred currency with its symbol and two decimals, or USDC when rates are unusable. */
  value: string;
  /** Muted second line: the settlement token amount, or "Rates unavailable". */
  sub: string;
}

/**
 * Sales page Received card. Rounds to the nearest cent, half up (12.345 shows 12.35, 12.344 shows 12.34),
 * so a merchant is never shown more than was received. USDC is treated as 1 USD, an estimate.
 */
export function receivedDisplay(units: string, currency: Fiat, rates: UsdRates | null, now: number): ReceivedDisplay {
  const usdcText = usdcTwoDecimals(units) ?? "0.00 USDC";
  if (rates && /^\d{1,30}$/.test(units)) {
    try {
      const fiat = usdToFiat(fromBaseUnits(BigInt(units), USDC_DECIMALS), currency, rates, now);
      const rounded = formatDecimal(fiat + 5n * 10n ** 15n, 2);
      return { value: `${CURRENCY_SYMBOL[currency]}${groupWhole(rounded)}`, sub: usdcText };
    } catch (e) {
      if (!(e instanceof FxUnavailableError)) throw e;
    }
  }
  return { value: usdcText, sub: "Rates unavailable" };
}
