import { decimal, fromBaseUnits, mul, parseDecimal, type Decimal } from "./decimal";
import { classifyAge, type Freshness } from "./freshness";
import type { MarketSnapshot } from "./snapshot";
import type { MintInspection } from "../solana/mint-policy";

export const MIN_LIQUIDITY_USD = decimal(50_000);
export const MIN_VOLUME_24H_USD = decimal(10_000);
/** 0.5% and 1% expressed in percent. */
export const IMPACT_WARN_PCT = parseDecimal("0.5")!;
export const IMPACT_MAX_PCT = decimal(1);

export type RejectionCode =
  | "MARKET_UNAVAILABLE"
  | "NO_POOL"
  | "MAPPING_MISSING"
  | "MAPPING_AMBIGUOUS"
  | "DATA_MALFORMED"
  | "PRICE_MISSING"
  | "PRICE_STALE"
  | "LIQUIDITY_BELOW_MIN"
  | "VOLUME_BELOW_MIN"
  | "DECIMALS_MISMATCH"
  | "AMOUNT_INVALID"
  | "MINT_CHECK_UNAVAILABLE"
  | "ROUTE_NOT_EXECUTABLE"
  | "IMPACT_EXCEEDS_MAX"
  | "IMPACT_UNKNOWN"
  | MintInspection["rejections"][number];

export type WarningCode = "IMPACT_ABOVE_PREFERRED" | "PRICE_REFRESH_RECOMMENDED";

/** Short, user-facing text. Internal logs use the codes. */
export const REASON_TEXT: Record<RejectionCode, string> = {
  MARKET_UNAVAILABLE: "Market data is unavailable right now.",
  NO_POOL: "No market data found for this token.",
  MAPPING_MISSING: "This token could not be matched to a verified market record.",
  MAPPING_AMBIGUOUS: "This token matches more than one market record.",
  DATA_MALFORMED: "Market data for this token is incomplete.",
  PRICE_MISSING: "No reliable price is available.",
  PRICE_STALE: "The price is out of date.",
  LIQUIDITY_BELOW_MIN: "Not enough liquidity.",
  VOLUME_BELOW_MIN: "Trading volume is too low.",
  DECIMALS_MISMATCH: "Token details do not match on-chain data.",
  AMOUNT_INVALID: "The amount is not valid.",
  MINT_CHECK_UNAVAILABLE: "The token could not be checked on-chain.",
  ROUTE_NOT_EXECUTABLE: "No executable route to USDC.",
  IMPACT_EXCEEDS_MAX: "Price impact is too high for this amount.",
  IMPACT_UNKNOWN: "Price impact could not be determined.",
  MINT_NOT_FOUND: "Token not found on-chain.",
  MINT_NOT_A_MINT: "This address is not a token.",
  PROGRAM_UNSUPPORTED: "Unsupported token program.",
  EXT_TRANSFER_FEE: "Tokens with transfer fees are not supported yet.",
  EXT_TRANSFER_HOOK: "Tokens with transfer hooks are not supported.",
  EXT_CONFIDENTIAL_TRANSFER: "Confidential transfer tokens are not supported.",
  EXT_NON_TRANSFERABLE: "This token cannot be transferred.",
  EXT_UNSUPPORTED: "This token uses an unsupported extension.",
};

export interface RouteCheck {
  executable: boolean;
  /** Route-provided price impact in percent as a decimal string, or null if the route gives none. */
  priceImpactPct: string | null;
}

export type EligibilityStatus = "eligible" | "eligible_with_warning" | "pending_route" | "rejected";

export interface EligibilityResult {
  status: EligibilityStatus;
  reasons: RejectionCode[];
  warnings: WarningCode[];
  freshness: Freshness | "unavailable";
  notionalUsd: Decimal | null;
}

export interface EligibilityInput {
  /** null when CoinGecko data could not be obtained and no usable cache exists. */
  market: MarketSnapshot | null;
  mint: MintInspection | null;
  now: number;
  /** Intended input amount in token base units. Omit for list level screening. */
  amountBaseUnits?: bigint;
  /** Omitted until the Jupiter adapter exists (Phase 3). Result is then `pending_route`. */
  route?: RouteCheck;
}

export function evaluateEligibility(input: EligibilityInput): EligibilityResult {
  const reasons = new Set<RejectionCode>();
  const warnings = new Set<WarningCode>();
  const { market, mint } = input;

  if (!market) {
    reasons.add("MARKET_UNAVAILABLE");
  } else {
    if (market.malformed) reasons.add("DATA_MALFORMED");
    if (!market.hasPool) reasons.add("NO_POOL");
    if (market.mappingAmbiguous) reasons.add("MAPPING_AMBIGUOUS");
    else if (!market.coingeckoId) reasons.add("MAPPING_MISSING");
    if (market.hasPool && !market.malformed) {
      if (market.priceUsd === null || market.priceUsd === 0n) reasons.add("PRICE_MISSING");
      if (market.liquidityUsd !== null && market.liquidityUsd < MIN_LIQUIDITY_USD) reasons.add("LIQUIDITY_BELOW_MIN");
      if (market.volume24hUsd !== null && market.volume24hUsd < MIN_VOLUME_24H_USD) reasons.add("VOLUME_BELOW_MIN");
    }
  }

  const freshness: EligibilityResult["freshness"] = market ? classifyAge(input.now - market.fetchedAt) : "unavailable";
  if (freshness === "stale") reasons.add("PRICE_STALE");
  if (freshness === "usable") warnings.add("PRICE_REFRESH_RECOMMENDED");

  if (!mint) reasons.add("MINT_CHECK_UNAVAILABLE");
  else {
    for (const r of mint.rejections) reasons.add(r);
    if (market?.decimals != null && mint.decimals !== null && market.decimals !== mint.decimals) reasons.add("DECIMALS_MISMATCH");
  }

  let notionalUsd: Decimal | null = null;
  if (input.amountBaseUnits !== undefined) {
    if (input.amountBaseUnits <= 0n) reasons.add("AMOUNT_INVALID");
    else if (market?.priceUsd != null && mint?.decimals != null) {
      notionalUsd = mul(fromBaseUnits(input.amountBaseUnits, mint.decimals), market.priceUsd);
    }
  }

  if (input.route) {
    if (!input.route.executable) reasons.add("ROUTE_NOT_EXECUTABLE");
    else {
      const impact = parseDecimal(input.route.priceImpactPct);
      if (impact === null) reasons.add("IMPACT_UNKNOWN");
      else if (impact > IMPACT_MAX_PCT) reasons.add("IMPACT_EXCEEDS_MAX");
      else if (impact > IMPACT_WARN_PCT) warnings.add("IMPACT_ABOVE_PREFERRED");
    }
  }

  const rejected = reasons.size > 0;
  const status: EligibilityStatus = rejected
    ? "rejected"
    : !input.route
      ? "pending_route"
      : warnings.has("IMPACT_ABOVE_PREFERRED")
        ? "eligible_with_warning"
        : "eligible";
  return { status, reasons: [...reasons], warnings: [...warnings], freshness, notionalUsd };
}
