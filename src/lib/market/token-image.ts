/** Hosts CoinGecko serves token logos from. The CSP img-src directive uses the same list. */
export const TOKEN_IMAGE_HOSTS = ["coin-images.coingecko.com", "assets.coingecko.com", "assets.geckoterminal.com"] as const;

/** Returns the URL only when it is https on an allowed CoinGecko host. Anything else is dropped, never replaced. */
export function safeTokenImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return (TOKEN_IMAGE_HOSTS as readonly string[]).includes(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}
