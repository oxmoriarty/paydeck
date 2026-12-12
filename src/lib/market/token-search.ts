import { includedTokens, type PoolsResponse } from "./coingecko-client";
import { MIN_LIQUIDITY_USD, MIN_VOLUME_24H_USD } from "./config";
import { parseDecimal, type Decimal } from "./decimal";
import { SOLANA_NETWORK } from "./snapshot";
import { safeTokenImageUrl } from "./token-image";

/** Results returned per search. Bounds CoinGecko, RPC and response size. */
export const SEARCH_RESULT_CAP = 10;
export const SEARCH_QUERY_MIN = 2;
export const SEARCH_QUERY_MAX = 64;

/** Letters, digits, space and a few punctuation marks seen in token names ("$WIF", "USD Coin", "Wrapped-SOL", "A.B"). */
const QUERY_PATTERN = /^[\p{L}\p{N} .$_\-+&']+$/u;

export type SearchQuery = { ok: true; query: string } | { ok: false };

/** Trims and collapses spaces. Length 2 to 64 and a restricted character set. Control characters never pass. */
export function normalizeSearchQuery(input: string): SearchQuery {
  const query = input.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (query.length < SEARCH_QUERY_MIN || query.length > SEARCH_QUERY_MAX) return { ok: false };
  if (!QUERY_PATTERN.test(query)) return { ok: false };
  return { ok: true, query };
}

export interface SearchCandidate {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  coingeckoId: string | null;
  /** Reserve of the deepest pool CoinGecko returned for this token. */
  liquidityUsd: Decimal | null;
  /** 24h volume of that same pool. */
  volume24hUsd: Decimal | null;
}

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Maps a CoinGecko pool search response to distinct Solana mints whose name or symbol contains the
 * query (case insensitive). The quote side of a pool (often USDC or SOL) is dropped unless it matches
 * the query itself. Liquidity and volume come from the deepest pool containing the token.
 */
export function candidatesFromPools(res: PoolsResponse, query: string): SearchCandidate[] {
  const q = query.toLowerCase();
  const tokens = includedTokens(res);
  const best = new Map<string, SearchCandidate>();
  for (const pool of res.data) {
    const reserve = parseDecimal(pool.attributes.reserve_in_usd);
    const volume = parseDecimal(pool.attributes.volume_usd?.h24);
    for (const side of [pool.relationships?.base_token?.data?.id, pool.relationships?.quote_token?.data?.id]) {
      if (!side?.startsWith(`${SOLANA_NETWORK}_`)) continue;
      const meta = tokens.get(side)?.[0];
      const mint = side.slice(SOLANA_NETWORK.length + 1);
      if (!meta || meta.address !== mint || !MINT_RE.test(mint)) continue;
      const name = meta.name ?? null;
      const symbol = meta.symbol ?? null;
      if (!(name ?? "").toLowerCase().includes(q) && !(symbol ?? "").toLowerCase().includes(q)) continue;
      const cur = best.get(mint);
      if (cur && (cur.liquidityUsd ?? -1n) >= (reserve ?? -1n)) continue;
      best.set(mint, {
        mint,
        symbol,
        name,
        imageUrl: safeTokenImageUrl(meta.image_url),
        coingeckoId: meta.coingecko_coin_id || null,
        liquidityUsd: reserve,
        volume24hUsd: volume,
      });
    }
  }
  return rankCandidates([...best.values()], q).slice(0, SEARCH_RESULT_CAP * 2);
}

/** Exact symbol first, then deeper liquidity, then higher volume, then mint for a stable order. */
export function rankCandidates(list: SearchCandidate[], lowerQuery: string): SearchCandidate[] {
  const exact = (c: SearchCandidate) => ((c.symbol ?? "").toLowerCase() === lowerQuery ? 1 : 0);
  return [...list].sort(
    (a, b) =>
      exact(b) - exact(a) ||
      cmpDesc(a.liquidityUsd, b.liquidityUsd) ||
      cmpDesc(a.volume24hUsd, b.volume24hUsd) ||
      (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0),
  );
}

function cmpDesc(a: Decimal | null, b: Decimal | null): number {
  const x = a ?? -1n;
  const y = b ?? -1n;
  return x === y ? 0 : x > y ? -1 : 1;
}

/** Held tokens first, then the order given (already by CoinGecko liquidity and volume). Stable. Capped. */
export function rankResults<T extends { held: boolean }>(rows: T[], cap = SEARCH_RESULT_CAP): T[] {
  return [...rows.filter((r) => r.held), ...rows.filter((r) => !r.held)].slice(0, cap);
}

/** Static (not per payment) market ineligibility from CoinGecko pool data. Null when the data passes. */
export function marketIneligibility(liquidityUsd: Decimal | null, volume24hUsd: Decimal | null): { code: string; message: string } | null {
  if (liquidityUsd === null || liquidityUsd < MIN_LIQUIDITY_USD) return { code: "LIQUIDITY_BELOW_MIN", message: "This token does not have enough liquidity to be used for payments." };
  if (volume24hUsd === null || volume24hUsd < MIN_VOLUME_24H_USD) return { code: "VOLUME_BELOW_MIN", message: "This token does not have enough trading volume to be used for payments." };
  return null;
}
