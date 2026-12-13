import { findSupportedWallet, SUPPORTED_WALLETS } from "../../features/wallet/supported-wallets";

/**
 * The wallet the payer says it will sign with, sent with a Jupiter order request (D-48). Untrusted: it is only used to
 * narrow the route set for the payer's own order (Phantom adds Lighthouse assertions to a transaction, which a JupiterZ
 * order cannot carry because a market maker signs the quoted message). It never changes the recipient, the amounts, the
 * tolerance or any check. Anything that is not a catalog id (or "embedded") is ignored and keeps all routes.
 */
export type OrderWalletId = (typeof SUPPORTED_WALLETS)[number]["id"] | "embedded";

const IDS: ReadonlySet<string> = new Set<string>([...SUPPORTED_WALLETS.map((w) => w.id), "embedded"]);

export function parseOrderWallet(value: unknown): OrderWalletId | null {
  return typeof value === "string" && IDS.has(value) ? (value as OrderWalletId) : null;
}

/** Only Phantom is skipped from the start. Every other wallet keeps all routes. */
export function excludesJupiterzFor(wallet: OrderWalletId | null): boolean {
  return wallet === "phantom";
}

/**
 * The wallet used as the routing hint for an order. The wallet the client sent wins when it is valid. Otherwise the wallet app
 * the account was linked with (the Wallet Standard name the server stored, mapped to a catalog id) is used. Both are only hints
 * that can narrow the route set (D-49), never a trust decision. An unknown or missing linked name gives null (all routes).
 */
export function routingWalletFor(requested: unknown, linkedWalletName: string | null | undefined): OrderWalletId | null {
  const sent = parseOrderWallet(requested);
  if (sent) return sent;
  return linkedWalletName ? (findSupportedWallet(linkedWalletName)?.id ?? null) : null;
}
