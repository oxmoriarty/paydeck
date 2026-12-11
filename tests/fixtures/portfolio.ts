/**
 * TEST FIXTURES ONLY. Hand written wallet token account lists and CoinGecko responses used to drive
 * PortfolioService. Not real chain or market data.
 */
import type { WalletTokenAccount } from "@/lib/solana/rpc-token-accounts";
import { OTHER_MINT, pool, poolsResponse, token } from "./market";

export const OWNER = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
export const USDC = OTHER_MINT;
export const WSOL = "So11111111111111111111111111111111111111112";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export const acct = (mint: string, amount: bigint, over: Partial<WalletTokenAccount> = {}): WalletTokenAccount => ({
  address: `acct-${mint.slice(0, 4)}-${amount}-${over.state ?? "i"}`,
  mint,
  program: "token",
  amount,
  decimals: mint === WSOL ? 9 : 6,
  state: "initialized",
  ...over,
});

/** A pools response for one mint with a given USD price. */
export function marketFor(mint: string, over: { price?: string | null; decimals?: number; symbol?: string; name?: string; reserve?: string; noPool?: boolean; image?: string } = {}) {
  const decimals = over.decimals ?? (mint === WSOL ? 9 : 6);
  const tok = token(mint, { symbol: over.symbol ?? "FIX", name: over.name ?? "Fixture", decimals, coingecko_coin_id: `id-${mint.slice(0, 4)}`, ...(over.image ? { image_url: over.image } : {}) });
  return poolsResponse(over.noPool ? [] : [pool({ address: `Pool${mint.slice(0, 4)}`, mint, price: over.price === undefined ? "1" : over.price, reserve: over.reserve })], [tok]);
}

/** BTC-denominated rates: USD 1, NGN 1500, EUR 0.9 per USD. */
export const ratesFixture = { rates: { usd: { value: 100000, type: "fiat" }, ngn: { value: 150000000, type: "fiat" }, eur: { value: 90000, type: "fiat" }, btc: { value: 1, type: "crypto" } } };
