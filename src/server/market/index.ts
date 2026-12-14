import "server-only";
import { z } from "zod";
import { CoinGeckoClient, CoinGeckoError } from "@/lib/market/coingecko-client";
import { FRESH_MAX_MS } from "@/lib/market/config";
import { PortfolioService } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { createUsdcLogoResolver } from "@/lib/market/usdc-logo";
import { transferFeeSupportFromEnv } from "@/lib/solana/transfer-fee";
import { HttpSolanaRpc } from "@/lib/solana/rpc";
import { fetchMintAccounts } from "@/lib/solana/rpc-mint";
import { fetchWalletTokenAccounts } from "@/lib/solana/rpc-token-accounts";

const marketEnv = z.object({
  COINGECKO_API_KEY: z.string().min(1),
  COINGECKO_API_BASE_URL: z.string().url(),
  SOLANA_RPC_URL: z.string().url(),
  SOLANA_RPC_FALLBACK_URL: z.string().url().optional().or(z.literal("")),
});

let service: MarketService | undefined;
let portfolio: PortfolioService | undefined;

/**
 * Lazily configured so `next build` works without secrets. There is deliberately no default base
 * URL and no keyless mode: the plan and key type must be set explicitly (D-01).
 * Throws CoinGeckoError("not_configured") when CoinGecko is not configured.
 */
export function marketService(): MarketService {
  if (service) return service;
  const env = marketEnv.safeParse(process.env);
  if (!env.success) throw new CoinGeckoError("not_configured");
  const rpc = env.data.SOLANA_RPC_URL;
  const fallback = env.data.SOLANA_RPC_FALLBACK_URL || undefined;
  service = new MarketService({
    client: new CoinGeckoClient({ apiKey: env.data.COINGECKO_API_KEY, baseUrl: env.data.COINGECKO_API_BASE_URL }),
    fetchMints: (mints) => fetchMintAccounts(rpc, mints, fetch, fallback),
    transferFeeSupport: transferFeeSupportFromEnv(process.env.TOKEN_2022_TRANSFER_FEE_SUPPORT),
  });
  return service;
}

/** Wallet portfolio, mint search and balance reads. RPC for accounts, CoinGecko for identity and value. */
export function portfolioService(): PortfolioService {
  if (portfolio) return portfolio;
  const env = marketEnv.safeParse(process.env);
  if (!env.success) throw new CoinGeckoError("not_configured");
  const rpc = env.data.SOLANA_RPC_URL;
  const fallback = env.data.SOLANA_RPC_FALLBACK_URL || undefined;
  portfolio = new PortfolioService({
    market: marketService(),
    fetchTokenAccounts: (owner) => fetchWalletTokenAccounts(rpc, owner, fetch, fallback),
    // Native SOL is the wallet's lamport balance, not a token account.
    fetchLamports: (owner) => new HttpSolanaRpc(rpc, fetch, fallback).getBalance(owner),
  });
  return portfolio;
}

const resolveUsdcLogo = createUsdcLogoResolver({
  fromSnapshot: async (mint) => (await marketService().snapshot(mint, FRESH_MAX_MS))?.imageUrl ?? null,
  fromTokenInfo: (mint) => marketService().tokenImage(mint),
});

/**
 * CoinGecko logo URL of the USDC mint, for the default token pill. Independent of the wallet: it tries the
 * pool snapshot, then the token info endpoint, and caches the answer in process. Null when CoinGecko is
 * unavailable or has no logo, in which case the pill shows the letter.
 */
export function usdcLogoUrl(mint: string): Promise<string | null> {
  return resolveUsdcLogo(mint);
}

/** CoinGecko name, symbol and logo of several mints in one batch (cached). For the Activity page. */
export function tokenIdentities(mints: string[]) {
  return marketService().tokenIdentities(mints);
}

/** Decimals of several mints from one Solana RPC mint inspection (cached). Null when a mint cannot be read. */
export async function mintDecimals(mints: string[]): Promise<Map<string, number | null>> {
  const inspected = await marketService().inspectMints(mints);
  return new Map(mints.map((m) => [m, inspected.get(m)?.decimals ?? null]));
}
