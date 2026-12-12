import bs58 from "bs58";

/** Same rule as isValidAddress in portfolio.ts, kept here so the client bundle stays small. */
function isValidMint(input: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input)) return false;
  try {
    return bs58.decode(input).length === 32;
  } catch {
    return false;
  }
}

export type TokenPageLink = { provider: "coingecko" | "geckoterminal"; href: string; label: string; logoSrc: string; text: string };

const COINGECKO_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UTM = "?utm_source=paydeck&utm_medium=referral";

/**
 * Outbound link to a token's page. CoinGecko coin page when the coin id is a plain slug, otherwise the
 * GeckoTerminal Solana token page for a valid mint. Returns null when neither input is valid, so no
 * link is shown. Values are validated and encoded before they reach a URL.
 */
export function tokenPageLink(coingeckoId: string | null | undefined, mint: string, symbol: string | null): TokenPageLink | null {
  const name = (symbol ?? "").trim().slice(0, 24) || "token";
  if (typeof coingeckoId === "string" && coingeckoId.length <= 100 && COINGECKO_ID.test(coingeckoId)) {
    return {
      provider: "coingecko",
      href: `https://www.coingecko.com/en/coins/${encodeURIComponent(coingeckoId)}${UTM}`,
      label: `View ${name} on CoinGecko`,
      logoSrc: "/brand/coingecko.svg",
      text: "CoinGecko",
    };
  }
  if (typeof mint === "string" && isValidMint(mint)) {
    return {
      provider: "geckoterminal",
      href: `https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(mint)}${UTM}`,
      label: `View ${name} on GeckoTerminal`,
      logoSrc: "/brand/geckoterminal.svg",
      text: "GeckoTerminal",
    };
  }
  return null;
}
