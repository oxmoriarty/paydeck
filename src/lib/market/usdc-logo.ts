/** How long a found logo URL is reused in this process, and how long a miss is remembered before CoinGecko is asked again. */
export const LOGO_HIT_TTL_MS = 6 * 60 * 60 * 1000;
export const LOGO_MISS_TTL_MS = 60 * 1000;

export interface UsdcLogoDeps {
  /** Image of the cached or fresh CoinGecko pool snapshot, null when none. May throw. */
  fromSnapshot: (mint: string) => Promise<string | null>;
  /** Image from the CoinGecko token info endpoint, null when none. May throw. */
  fromTokenInfo: (mint: string) => Promise<string | null>;
  now?: () => number;
}

/**
 * Resolves the CoinGecko logo of the USDC mint for the default pill. It does not depend on the wallet.
 * Order: pool snapshot, then token info. Results are cached in process (a hit for hours, a miss for a minute).
 * Only CoinGecko supplies the URL. When nothing is available the result is null and the pill keeps the letter.
 */
export function createUsdcLogoResolver(deps: UsdcLogoDeps): (mint: string) => Promise<string | null> {
  const now = deps.now ?? (() => Date.now());
  const cache = new Map<string, { url: string | null; until: number }>();
  const attempt = async (f: (mint: string) => Promise<string | null>, mint: string) => {
    try {
      return await f(mint);
    } catch {
      return null;
    }
  };
  return async (mint) => {
    if (!mint) return null;
    const hit = cache.get(mint);
    if (hit && hit.until > now()) return hit.url;
    const url = (await attempt(deps.fromSnapshot, mint)) ?? (await attempt(deps.fromTokenInfo, mint));
    cache.set(mint, { url, until: now() + (url ? LOGO_HIT_TTL_MS : LOGO_MISS_TTL_MS) });
    return url;
  };
}
