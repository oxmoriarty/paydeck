/**
 * Catalog of the wallets Paydeck supports. Pure module (no browser access) so it is unit tested.
 *
 * Wallets are matched by their exact Wallet Standard registered name. Substring or case-insensitive
 * matching is deliberately avoided so a look-alike wallet cannot pass itself off as an approved one.
 *
 * Mobile deep links are only defined where the wallet's official documentation publishes a browse
 * link format. Wallets without a documented link get an install link only. Nothing here is verified
 * on a real device; see paydeck-spec/AUTH_WALLET.md.
 */

export type SupportedWalletId = "phantom" | "solflare" | "jupiter" | "backpack" | "trust";

export interface WalletDeeplink {
  base: "https://phantom.com/ul/v1" | "https://solflare.com/ul/v1" | "https://backpack.app/ul/v1";
  /** Query parameter that carries the wallet encryption public key in the connect response. */
  walletKeyParam: "phantom_encryption_public_key" | "solflare_encryption_public_key" | "wallet_encryption_public_key";
  /** Phantom deprecates signAndSendTransaction, so refunds by deeplink are only possible where this is true. */
  supportsSignAndSend: boolean;
  docs: string;
}

export interface SupportedWallet {
  id: SupportedWalletId;
  displayName: string;
  /** Exact Wallet Standard `name` values accepted for this wallet. */
  standardNames: readonly string[];
  installUrl: string;
  /** Builds the link that opens `pageUrl` in the wallet in-app browser. Absent when no official format is documented. */
  mobileLink?: (pageUrl: string, ref: string) => string;
  /**
   * Encrypted same-device deeplink protocol (connect/sign with redirect_link back to the calling browser).
   * Only Phantom, Solflare and Backpack publish it. Absent means no such protocol is documented.
   */
  deeplink?: WalletDeeplink;
  /** Official documentation the details above came from (checked 2026-12-10). */
  source: string;
}

export const SUPPORTED_WALLETS: readonly SupportedWallet[] = [
  {
    id: "phantom",
    displayName: "Phantom",
    standardNames: ["Phantom"],
    installUrl: "https://phantom.com/download",
    mobileLink: (url, ref) => `https://phantom.com/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}`,
    deeplink: {
      base: "https://phantom.com/ul/v1",
      walletKeyParam: "phantom_encryption_public_key",
      supportsSignAndSend: false,
      docs: "https://docs.phantom.com/phantom-deeplinks/provider-methods/connect.md",
    },
    source: "https://docs.phantom.com/phantom-deeplinks/other-methods/browse",
  },
  {
    id: "solflare",
    displayName: "Solflare",
    standardNames: ["Solflare"],
    installUrl: "https://www.solflare.com/download/",
    mobileLink: (url, ref) => `https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}`,
    deeplink: {
      base: "https://solflare.com/ul/v1",
      walletKeyParam: "solflare_encryption_public_key",
      supportsSignAndSend: true,
      docs: "https://docs.solflare.com/solflare/technical/deeplinks/provider-methods/connect.md",
    },
    source: "https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse",
  },
  {
    id: "jupiter",
    displayName: "Jupiter Wallet",
    standardNames: ["Jupiter", "Jupiter Wallet"],
    installUrl: "https://jup.ag/mobile",
    // No same-device redirect protocol (deeplink field) is documented for Jupiter. No browse deep link either. Jupiter Mobile connects by QR/WalletConnect, which Paydeck does not use.
    source: "https://developers.jup.ag/docs/tool-kits/wallet-kit/jupiter-wallet-extension.md",
  },
  {
    id: "backpack",
    displayName: "Backpack",
    standardNames: ["Backpack"],
    installUrl: "https://backpack.app/download",
    mobileLink: (url, ref) => `https://backpack.app/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}`,
    // The Backpack connect page is ambiguous about the key parameter name; wallet_encryption_public_key is the only one accepted.
    deeplink: {
      base: "https://backpack.app/ul/v1",
      walletKeyParam: "wallet_encryption_public_key",
      supportsSignAndSend: true,
      docs: "https://docs.backpack.app/deeplinks/provider-methods/connect.md",
    },
    source: "https://docs.backpack.app/deeplinks/other-methods/browse",
  },
  {
    id: "trust",
    displayName: "Trust Wallet",
    standardNames: ["Trust", "Trust Wallet"],
    installUrl: "https://trustwallet.com/download",
    // No same-device redirect protocol (deeplink field) is documented for Trust Wallet. The official developer docs could not be fetched to confirm a browse link, so none is offered. Install link only.
    source: "https://developer.trustwallet.com/ (browse link not verified)",
  },
];

/** Returns the catalog entry whose registered Wallet Standard name matches exactly, or undefined. */
export function findSupportedWallet(name: string): SupportedWallet | undefined {
  return SUPPORTED_WALLETS.find((s) => s.standardNames.includes(name));
}

/** Keeps only wallets in the catalog. Unrecognised wallets are never returned. */
export function filterApprovedWallets<T extends { name: string }>(wallets: readonly T[]): T[] {
  return wallets.filter((w) => findSupportedWallet(w.name) !== undefined);
}

/** Catalog entries with no detected wallet. */
export function undetectedWallets(detected: readonly { name: string }[]): SupportedWallet[] {
  const found = new Set(filterApprovedWallets(detected).map((w) => findSupportedWallet(w.name)!.id));
  return SUPPORTED_WALLETS.filter((s) => !found.has(s.id));
}

/**
 * Link that opens the current page in the wallet in-app browser. Built from the page origin, path and query
 * only (no hash, no user input). Returns null when the wallet has no documented link or the origin is not https.
 */
export function buildMobileLink(wallet: SupportedWallet, location: { origin: string; pathname: string; search: string }): string | null {
  if (!wallet.mobileLink) return null;
  if (!location.origin.startsWith("https://")) return null;
  return wallet.mobileLink(`${location.origin}${location.pathname}${location.search}`, location.origin);
}

export function isMobileUserAgent(ua: string): boolean {
  return /Android|iPhone|iPad|iPod/i.test(ua);
}
