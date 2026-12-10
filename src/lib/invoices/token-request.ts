import { REASON_TEXT, type RejectionCode } from "../market/eligibility";
import type { MarketService } from "../market/service";
import { USDC_DECIMALS } from "./settlement";

/**
 * Token denominated payment requests (FEAT-005).
 *
 * The requester asks for a quantity of a token. The requester is still paid in USDC through the shared
 * payment engine, so the USDC owed is the token quantity at the CoinGecko USD price. Market data comes
 * only from CoinGecko through MarketService (checkEligibility refetches). Jupiter is never consulted
 * here. The mint decimals come from RPC mint inspection (inspection only). The price is never stored on
 * the request: it is computed again at creation and every time a payer starts a payment.
 */

/** Largest requested quantity in base units. Keeps every intermediate product far inside bigint and numeric(38,18) range. */
export const MAX_TOKEN_BASE_UNITS = 10n ** 30n;

export type TokenMarket = Pick<MarketService, "checkEligibility">;

export class TokenPricingError extends Error {
  constructor(
    readonly kind: "market_unavailable" | "token_ineligible" | "invalid_amount",
    readonly reasons: { code: string; message: string }[] = [],
  ) {
    super(kind);
  }
}

export interface TokenPricing {
  /** The requested quantity in token base units, exact. */
  baseUnits: bigint;
  /** USDC base units the requester must receive. Rounded up so the requester is never short. */
  targetUsdcBaseUnits: bigint;
  /** Scaled by 1e18 (see market/decimal). */
  priceUsd: bigint;
  /** CoinGecko fetch time in epoch ms. */
  fetchedAt: number;
  decimals: number;
  symbol: string | null;
}

/** Exact decimal string to integer base units. Null for zero, excess precision, a sign, or an out of range value. */
export function decimalToBaseUnits(input: string, decimals: number): bigint | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const m = /^(\d{1,20})(?:\.(\d{1,18}))?$/.exec(input.trim());
  if (!m) return null;
  const frac = m[2] ?? "";
  if (frac.length > decimals) return null;
  const v = BigInt(m[1] + frac.padEnd(decimals, "0"));
  return v > 0n && v <= MAX_TOKEN_BASE_UNITS ? v : null;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** USDC owed for `baseUnits` of a token priced at `priceUsd` (1e18 scaled). Pure integer math. */
export function tokenToUsdcBaseUnits(baseUnits: bigint, decimals: number, priceUsd: bigint): bigint {
  if (baseUnits <= 0n || priceUsd <= 0n) throw new RangeError("invalid_token_amount");
  const target = ceilDiv(baseUnits * priceUsd * 10n ** BigInt(USDC_DECIMALS), 10n ** BigInt(decimals) * 10n ** 18n);
  return target < 1n ? 1n : target;
}

const unavailable = (codes: RejectionCode[]) => codes.includes("MARKET_UNAVAILABLE") || codes.includes("MINT_CHECK_UNAVAILABLE");

/**
 * Eligibility and price at the requested quantity. Requires fresh CoinGecko data: a cached `usable`
 * price is not good enough to fix what a person owes. Expected decimals (from the stored request) must
 * match the chain, so a request can never be re-interpreted at a different scale.
 */
export async function priceTokenQuantity(
  market: TokenMarket,
  input: { mint: string; quantity: bigint | { decimalAmount: string }; expectedDecimals?: number },
): Promise<TokenPricing> {
  let check;
  try {
    // Eligibility rules do not depend on the amount, so a decimal amount is probed with 1 base unit
    // and converted once the on-chain decimals are known.
    check = await market.checkEligibility(input.mint, typeof input.quantity === "bigint" ? input.quantity : 1n);
  } catch (e) {
    if (e instanceof RangeError) throw new TokenPricingError("token_ineligible", [{ code: "MAPPING_MISSING", message: REASON_TEXT.MAPPING_MISSING }]);
    throw new TokenPricingError("market_unavailable");
  }
  const reasons = new Set<RejectionCode>(check.result.reasons);
  if (check.result.status === "rejected" && unavailable([...reasons])) throw new TokenPricingError("market_unavailable");
  if (check.result.freshness !== "fresh") reasons.add(check.result.freshness === "unavailable" ? "MARKET_UNAVAILABLE" : "PRICE_STALE");
  const decimals = check.inspection?.decimals ?? null;
  if (decimals === null) reasons.add("MINT_CHECK_UNAVAILABLE");
  else if (input.expectedDecimals !== undefined && input.expectedDecimals !== decimals) reasons.add("DECIMALS_MISMATCH");
  const price = check.market?.priceUsd ?? null;
  if (price === null || price <= 0n) reasons.add("PRICE_MISSING");
  if (reasons.size > 0 || decimals === null || price === null || !check.market) {
    const list = [...reasons];
    if (unavailable(list) && !list.includes("DECIMALS_MISMATCH") && !list.includes("PRICE_STALE")) throw new TokenPricingError("market_unavailable");
    throw new TokenPricingError("token_ineligible", list.map((code) => ({ code, message: REASON_TEXT[code] })));
  }
  const baseUnits = typeof input.quantity === "bigint" ? input.quantity : decimalToBaseUnits(input.quantity.decimalAmount, decimals);
  if (baseUnits === null) throw new TokenPricingError("invalid_amount");
  return {
    baseUnits,
    targetUsdcBaseUnits: tokenToUsdcBaseUnits(baseUnits, decimals, price),
    priceUsd: price,
    fetchedAt: check.market.fetchedAt,
    decimals,
    symbol: check.market.symbol,
  };
}

/** A symbol safe to store and show. CoinGecko supplies it, never the client. Falls back to the first four mint characters. */
export function safeSymbol(symbol: string | null, mint: string): string {
  const s = (symbol ?? "").replace(/[^A-Za-z0-9._$-]/g, "").slice(0, 16);
  return s || mint.slice(0, 4);
}
