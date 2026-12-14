/** Page load lookup of token details for Activity rows. Framework free: the providers are passed in so it can be tested. */
import type { ActivityItem } from "@/lib/invoices/types";
import { mintsForLogos, mintsNeedingDecimals, type TokenDetails } from "@/features/activity/logic";

export interface TokenLookupDeps {
  /** CoinGecko name, symbol and logo for many mints in one batch. */
  identities: (mints: string[]) => Promise<Map<string, { symbol: string | null; name: string | null; imageUrl: string | null } | null>>;
  /** Decimals from Solana RPC mint inspection for many mints in one call. */
  decimals: (mints: string[]) => Promise<Map<string, number | null>>;
}

export interface TokenLookupResult {
  logos: Record<string, string | null>;
  details: Record<string, TokenDetails>;
}

/** A provider that is not configured throws synchronously, so the call is wrapped as well as awaited. */
async function attempt<T>(f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch {
    return null;
  }
}

/**
 * At most one CoinGecko batch call (identity and logo, only the mints these rows show) and at most one RPC call
 * (decimals, only for paying tokens whose decimals are not saved and not known). Either call failing leaves its
 * part empty, so rows fall back to the short mint and nothing is invented.
 */
export async function lookupActivityTokens(items: ActivityItem[], usdcMint: string, deps: TokenLookupDeps): Promise<TokenLookupResult> {
  const logoMints = mintsForLogos(items, usdcMint);
  const decimalMints = mintsNeedingDecimals(items, usdcMint);
  const [ids, decs] = await Promise.all([
    logoMints.length ? attempt(() => deps.identities(logoMints)) : null,
    decimalMints.length ? attempt(() => deps.decimals(decimalMints)) : null,
  ]);
  const logos: Record<string, string | null> = {};
  const details: Record<string, TokenDetails> = {};
  for (const m of logoMints) {
    const id = ids?.get(m) ?? null;
    logos[m] = id?.imageUrl ?? null;
    details[m] = { symbol: id?.symbol ?? null, name: id?.name ?? null, decimals: decs?.get(m) ?? null };
  }
  for (const m of decimalMints) details[m] = { ...details[m], decimals: decs?.get(m) ?? null };
  return { logos, details };
}
