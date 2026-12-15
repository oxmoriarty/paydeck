import type { ExchangeRates } from "./coingecko-client";
import { div, mul, parseDecimal, type Decimal } from "./decimal";
import { USABLE_MAX_MS } from "./freshness";
import type { MarketSnapshot } from "./snapshot";

export const FIAT = ["NGN", "USD", "EUR"] as const;
export type Fiat = (typeof FIAT)[number];

export interface UsdRates {
  /** 1 USD expressed in each fiat currency. */
  perUsd: Record<Fiat, Decimal>;
  fetchedAt: number;
  endpoint: string;
}

export class FxUnavailableError extends Error {
  constructor(readonly reason: "missing_currency" | "stale") {
    super(`fx_${reason}`);
  }
}

/**
 * D-07: CoinGecko /exchange_rates returns BTC-denominated values (1 BTC = value units). The USD to X
 * rate is therefore value[x] / value[usd]. The endpoint documents no source timestamp, so the
 * conversion timestamp is our fetch time (fetched_at).
 */
export function usdRatesFrom(res: ExchangeRates, fetchedAt: number): UsdRates {
  const perUsd = {} as Record<Fiat, Decimal>;
  const usd = parseDecimal(res.rates["usd"]?.value);
  if (!usd || usd === 0n) throw new FxUnavailableError("missing_currency");
  for (const code of FIAT) {
    const entry = res.rates[code.toLowerCase()];
    const v = entry && entry.type === "fiat" ? parseDecimal(entry.value) : null;
    if (!v || v === 0n) throw new FxUnavailableError("missing_currency");
    perUsd[code] = div(v, usd);
  }
  return { perUsd, fetchedAt, endpoint: "/exchange_rates" };
}

export function usdToFiat(usd: Decimal, currency: Fiat, rates: UsdRates, now: number): Decimal {
  if (now - rates.fetchedAt > USABLE_MAX_MS) throw new FxUnavailableError("stale");
  return mul(usd, rates.perUsd[currency]);
}

export function fiatToUsd(amount: Decimal, currency: Fiat, rates: UsdRates, now: number): Decimal {
  if (now - rates.fetchedAt > USABLE_MAX_MS) throw new FxUnavailableError("stale");
  return div(amount, rates.perUsd[currency]);
}

/** The currencies CoinGecko is asked to price tokens in directly. USD is excluded: the onchain USD price is the one payments use. */
export const DIRECT_FIAT: readonly Fiat[] = ["NGN", "EUR"];

/**
 * D-51: one token's price in `currency`. CoinGecko's direct price (/simple/token_price) is used when the snapshot
 * has a fresh one. Otherwise the onchain USD price is converted with the /exchange_rates rate (D-07), which is
 * still CoinGecko data. Throws FxUnavailableError when neither route is available. Display only.
 */
export function tokenPriceIn(
  market: Pick<MarketSnapshot, "priceUsd" | "fiatPrices" | "fiatFetchedAt">,
  currency: Fiat,
  rates: UsdRates | null,
  now: number,
): { price: Decimal; source: "direct" | "converted" } {
  const direct = DIRECT_FIAT.includes(currency) ? market.fiatPrices?.[currency] : undefined;
  if (direct && direct > 0n && market.fiatFetchedAt !== undefined && now - market.fiatFetchedAt <= USABLE_MAX_MS) return { price: direct, source: "direct" };
  if (!rates || market.priceUsd === null) throw new FxUnavailableError("missing_currency");
  return { price: usdToFiat(market.priceUsd, currency, rates, now), source: "converted" };
}
