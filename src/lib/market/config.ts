import { decimal, parseDecimal } from "./decimal";

/**
 * Single source of truth for token eligibility and market freshness thresholds
 * (COINGECKO_INTEGRATION.md, TOKEN_2022_POLICY.md). Change them here only.
 */
export const MIN_LIQUIDITY_USD = decimal(50_000);
export const MIN_VOLUME_24H_USD = decimal(10_000);
/** Price impact in percent. Above the preferred level a warning is raised, above the max the token is rejected. */
export const IMPACT_WARN_PCT = parseDecimal("0.5")!;
export const IMPACT_MAX_PCT = decimal(1);

/** Market data up to this age is fresh. */
export const FRESH_MAX_MS = 2 * 60 * 1000;
/** Between FRESH_MAX_MS and this age data must be refreshed before payment. Older data is stale. */
export const USABLE_MAX_MS = 5 * 60 * 1000;
