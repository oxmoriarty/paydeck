import "server-only";
import { z } from "zod";
import { CoinGeckoClient, CoinGeckoError } from "@/lib/market/coingecko-client";
import { MarketService } from "@/lib/market/service";
import { fetchMintAccounts } from "@/lib/solana/rpc-mint";

const marketEnv = z.object({
  COINGECKO_API_KEY: z.string().min(1),
  COINGECKO_API_BASE_URL: z.string().url(),
  SOLANA_RPC_URL: z.string().url(),
});

let service: MarketService | undefined;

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
  service = new MarketService({
    client: new CoinGeckoClient({ apiKey: env.data.COINGECKO_API_KEY, baseUrl: env.data.COINGECKO_API_BASE_URL }),
    fetchMints: (mints) => fetchMintAccounts(rpc, mints),
  });
  return service;
}
