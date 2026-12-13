/**
 * Embedded wallets (Openfort) are optional. They are on only when BOTH NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY and
 * NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY are set and look valid. When either is missing nothing Openfort related is
 * shown, mounted, loaded or allowed by the Content Security Policy. Paydeck needs no Openfort secret key: it never calls
 * the Openfort API from the server. No imports on purpose: usable from the proxy, the config check script and tests.
 */
type Env = Record<string, string | undefined>;

export type SolanaCluster = "mainnet-beta" | "devnet";

export const DEFAULT_BROWSER_RPC: Record<SolanaCluster, string> = {
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
};

export type EmbeddedConfig =
  | { enabled: false }
  | {
      enabled: true;
      publishableKey: string;
      shieldPublishableKey: string;
      cluster: SolanaCluster;
      /** RPC endpoint the Openfort SDK in the browser uses. Public. https only, no credentials. Never SOLANA_RPC_URL. */
      browserRpcUrl: string;
    };

const clean = (v: string | undefined) => (v ?? "").trim();
// Openfort publishable keys look like pk_test_... or pk_live_.... The Shield publishable key is an opaque id.
const PUBLISHABLE = /^pk_(test|live)_[A-Za-z0-9_-]{8,200}$/;
const SHIELD = /^[A-Za-z0-9_-]{8,200}$/;

/** https only, no credentials, no query or fragment. Returns the normalized URL or null. */
export function publicHttpsUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
    return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/$/, ""));
  } catch {
    return null;
  }
}

/** The cluster comes from Paydeck's network setting. Anything other than the exact string "devnet" is mainnet-beta. */
export function clusterFromEnv(env: Env): SolanaCluster {
  return clean(env.NEXT_PUBLIC_SOLANA_NETWORK) === "devnet" ? "devnet" : "mainnet-beta";
}

export function embeddedConfig(env: Env): EmbeddedConfig {
  const publishableKey = clean(env.NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY);
  const shieldPublishableKey = clean(env.NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY);
  if (!PUBLISHABLE.test(publishableKey) || !SHIELD.test(shieldPublishableKey)) return { enabled: false };
  const cluster = clusterFromEnv(env);
  const rpc = clean(env.NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL);
  // A bad value falls back to the public default for the cluster. It never falls back to the server RPC URL.
  const browserRpcUrl = (rpc ? publicHttpsUrl(rpc) : null) ?? DEFAULT_BROWSER_RPC[cluster];
  return { enabled: true, publishableKey, shieldPublishableKey, cluster, browserRpcUrl };
}

export type WalletKind = "external" | "embedded";

/** Anything other than the exact string "embedded" is external: the safe default before the migration is applied. */
export function parseWalletKind(raw: unknown): WalletKind {
  return raw === "embedded" ? "embedded" : "external";
}

/** Hosts from the Openfort Content Security Policy guide (frame-src, child-src, connect-src) plus the browser RPC. */
export function openfortHostsForCsp(browserRpcUrl: string, cluster: SolanaCluster = "mainnet-beta"): { frame: string[]; connect: string[] } {
  const rpc = publicHttpsUrl(browserRpcUrl) ?? DEFAULT_BROWSER_RPC[cluster];
  const origin = new URL(rpc).origin;
  return {
    frame: ["https://embed.openfort.io"],
    connect: ["https://api.openfort.io", "https://embed.openfort.io", "https://shield.openfort.io", origin, origin.replace("https://", "wss://")],
  };
}
