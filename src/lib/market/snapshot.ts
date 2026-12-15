import { includedTokens, type PoolItem, type PoolsResponse } from "./coingecko-client";
import { safeTokenImageUrl } from "./token-image";
import { parseDecimal, type Decimal } from "./decimal";
import type { Fiat } from "./fx";

export const SOLANA_NETWORK = "solana";

/** What CoinGecko told us about one mint at one time. Missing values stay null, never invented. */
export interface MarketSnapshot {
  mint: string;
  coingeckoId: string | null;
  mappingAmbiguous: boolean;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  /** CoinGecko logo URL, only when it passes safeTokenImageUrl. */
  imageUrl: string | null;
  priceUsd: Decimal | null;
  /** CoinGecko 24 hour price change in percent (signed). Absent or null when CoinGecko sent none. */
  change24hPct?: number | null;
  poolAddress: string | null;
  liquidityUsd: Decimal | null;
  volume24hUsd: Decimal | null;
  /**
   * D-51: CoinGecko's own price of one token in a fiat currency (NGN, EUR), from /simple/token_price. Absent when
   * CoinGecko does not list the token as a coin or the call failed. Display only, never a payment input.
   */
  fiatPrices?: Partial<Record<Fiat, Decimal>>;
  /** When fiatPrices was fetched (ms). Its own clock, so a late or failed direct call never ages the USD price. */
  fiatFetchedAt?: number;
  hasPool: boolean;
  malformed: boolean;
  fetchedAt: number;
  endpoint: string;
}

const tokenId = (mint: string) => `${SOLANA_NETWORK}_${mint}`;

interface Candidate {
  pool: PoolItem;
  price: Decimal | null;
  reserve: Decimal | null;
  volume: Decimal | null;
  malformed: boolean;
}

function candidate(pool: PoolItem, mint: string): Candidate | null {
  const base = pool.relationships?.base_token?.data?.id;
  const quote = pool.relationships?.quote_token?.data?.id;
  const side = base === tokenId(mint) ? pool.attributes.base_token_price_usd : quote === tokenId(mint) ? pool.attributes.quote_token_price_usd : undefined;
  if (side === undefined) return null;
  const price = parseDecimal(side);
  const reserve = parseDecimal(pool.attributes.reserve_in_usd);
  const volume = parseDecimal(pool.attributes.volume_usd?.h24);
  return { pool, price, reserve, volume, malformed: price === null || reserve === null || volume === null };
}

/**
 * Deterministic pool rule (documented in COINGECKO_INTEGRATION.md addendum): consider only pools in
 * which the mint is the base or quote token. Pick the pool with the highest valid reserve_in_usd.
 * Ties break on the lexicographically smaller pool address. Thresholds are applied to that single
 * pool, never to a sum across pools and never to a pool that does not contain the mint.
 */
export function selectPool(candidates: Candidate[]): Candidate | null {
  const valid = candidates.filter((c) => c.reserve !== null);
  if (valid.length === 0) return candidates[0] ?? null;
  return valid.sort((a, b) => (a.reserve! === b.reserve! ? a.pool.attributes.address.localeCompare(b.pool.attributes.address) : a.reserve! > b.reserve! ? -1 : 1))[0];
}

export function buildSnapshot(mint: string, res: PoolsResponse, fetchedAt: number, endpoint: string): MarketSnapshot {
  const tokens = includedTokens(res).get(tokenId(mint)) ?? [];
  const ids = new Set(tokens.map((t) => t.coingecko_coin_id ?? null));
  const addressOk = tokens.every((t) => t.address === mint);
  const mappingAmbiguous = tokens.length > 0 && (ids.size > 1 || !addressOk);
  const coingeckoId = !mappingAmbiguous && ids.size === 1 ? ([...ids][0] || null) : null;
  const meta = tokens[0];

  const chosen = selectPool(res.data.map((p) => candidate(p, mint)).filter((c): c is Candidate => c !== null));
  return {
    mint,
    coingeckoId,
    mappingAmbiguous,
    symbol: meta?.symbol ?? null,
    name: meta?.name ?? null,
    decimals: meta?.decimals ?? null,
    imageUrl: safeTokenImageUrl(meta?.image_url),
    priceUsd: chosen?.price ?? null,
    poolAddress: chosen?.pool.attributes.address ?? null,
    liquidityUsd: chosen?.reserve ?? null,
    volume24hUsd: chosen?.volume ?? null,
    hasPool: chosen !== null,
    malformed: chosen?.malformed ?? false,
    fetchedAt,
    endpoint,
  };
}
