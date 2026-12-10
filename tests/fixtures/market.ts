/**
 * TEST FIXTURES ONLY. These objects are hand written to match the response shapes documented at
 * https://docs.coingecko.com (checked 2026-12-10). They are NOT real CoinGecko data and must never
 * be served by the app. No CoinGecko key was available to capture real responses.
 */
import type { PoolsResponse } from "@/lib/market/coingecko-client";

export const MINT = "So11111111111111111111111111111111111111112";
export const OTHER_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export function pool(opts: {
  address: string;
  mint?: string;
  side?: "base" | "quote";
  price?: string | null;
  reserve?: string | null;
  volume?: string | null;
}) {
  const mint = opts.mint ?? MINT;
  const side = opts.side ?? "base";
  const other = `solana_${OTHER_MINT}`;
  const price = opts.price === undefined ? "150.5" : opts.price;
  return {
    id: `solana_${opts.address}`,
    type: "pool",
    attributes: {
      address: opts.address,
      name: "FIXTURE / FIXTURE",
      base_token_price_usd: side === "base" ? price : "1",
      quote_token_price_usd: side === "quote" ? price : "1",
      reserve_in_usd: opts.reserve === undefined ? "250000" : opts.reserve,
      volume_usd: { h24: opts.volume === undefined ? "90000" : opts.volume },
    },
    relationships: {
      base_token: { data: { id: side === "base" ? `solana_${mint}` : other } },
      quote_token: { data: { id: side === "quote" ? `solana_${mint}` : other } },
    },
  };
}

export function token(mint: string, over: Record<string, unknown> = {}) {
  return {
    id: `solana_${mint}`,
    type: "token",
    attributes: { address: mint, name: "Fixture Token", symbol: "FIX", decimals: 9, coingecko_coin_id: "fixture-token", ...over },
  };
}

export function poolsResponse(pools: ReturnType<typeof pool>[], tokens = [token(MINT), token(OTHER_MINT, { symbol: "USDC", decimals: 6, coingecko_coin_id: "usd-coin" })]): PoolsResponse {
  return { data: pools, included: tokens } as PoolsResponse;
}

export const mintAccount = (owner: string, extensions?: { extension: string }[], decimals = 9) => ({
  owner,
  data: { parsed: { type: "mint", info: { decimals, isInitialized: true, ...(extensions ? { extensions } : {}) } } },
});
