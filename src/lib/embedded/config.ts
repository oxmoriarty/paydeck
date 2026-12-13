/**
 * Embedded wallets (Privy) are optional. They are on only when BOTH NEXT_PUBLIC_PRIVY_APP_ID and
 * PRIVY_APP_SECRET are set. When either is missing nothing Privy related is shown, mounted, loaded or
 * allowed by the Content Security Policy. No imports on purpose: usable from the proxy, the config check
 * script and tests.
 */
type Env = Record<string, string | undefined>;

export const DEFAULT_PRIVY_SOLANA_RPC_URL = "https://api.mainnet-beta.solana.com";

export type EmbeddedConfig =
  | { enabled: false }
  | {
      enabled: true;
      appId: string;
      appSecret: string;
      /** RPC endpoint the browser uses ONLY to broadcast Privy signed refund transfers. https only. */
      solanaRpcUrl: string;
    };

const clean = (v: string | undefined) => (v ?? "").trim();
const APP_ID = /^[A-Za-z0-9_-]{8,64}$/;

function httpsUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.origin + (u.pathname === "/" ? "" : u.pathname);
  } catch {
    return null;
  }
}

export function embeddedConfig(env: Env): EmbeddedConfig {
  const appId = clean(env.NEXT_PUBLIC_PRIVY_APP_ID);
  const appSecret = clean(env.PRIVY_APP_SECRET);
  if (!appId || !appSecret || !APP_ID.test(appId)) return { enabled: false };
  const rpc = clean(env.NEXT_PUBLIC_PRIVY_SOLANA_RPC_URL);
  const solanaRpcUrl = (rpc ? httpsUrl(rpc) : null) ?? DEFAULT_PRIVY_SOLANA_RPC_URL;
  return { enabled: true, appId, appSecret, solanaRpcUrl };
}

export type WalletKind = "external" | "embedded";

/** Anything other than the exact string "embedded" is external: the safe default before the migration is applied. */
export function parseWalletKind(raw: unknown): WalletKind {
  return raw === "embedded" ? "embedded" : "external";
}

/** Content Security Policy hosts Privy needs (Privy docs: Content security policy, "Required domains"). */
export function privyHostsForCsp(solanaRpcUrl: string): { frame: string[]; connect: string[] } {
  const rpc = httpsUrl(solanaRpcUrl) ?? DEFAULT_PRIVY_SOLANA_RPC_URL;
  return {
    // Privy docs, "Required domains": child-src and frame-src.
    frame: ["https://auth.privy.io", "https://verify.walletconnect.com", "https://verify.walletconnect.org", "https://challenges.cloudflare.com"],
    // Privy docs connect-src list plus the refund broadcast RPC (https and its websocket).
    connect: [
      "https://auth.privy.io",
      "wss://relay.walletconnect.com",
      "wss://relay.walletconnect.org",
      "wss://www.walletlink.org",
      "https://*.rpc.privy.systems",
      "https://explorer-api.walletconnect.com",
      new URL(rpc).origin,
      new URL(rpc).origin.replace("https://", "wss://"),
    ],
  };
}
