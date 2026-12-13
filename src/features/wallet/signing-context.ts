import type { Wallet } from "@wallet-standard/base";
import { findSupportedWallet, isMobileUserAgent, type SupportedWalletId } from "./supported-wallets";

/**
 * Wallet name and platform sent with a signed transaction so the server can log them when it refuses the transaction.
 * Diagnostics only: the server never uses them for a decision. No keys or addresses.
 */
export type SigningContext = { walletName?: string; walletPlatform: "extension" | "in-app" | "deeplink" | "embedded" };

/** An injected Wallet Standard wallet is an extension on a computer and the wallet's in-app browser on a phone. */
export function injectedSigningContext(wallet: Pick<Wallet, "name">, userAgent: string): SigningContext {
  return { walletName: wallet.name.slice(0, 60), walletPlatform: isMobileUserAgent(userAgent) ? "in-app" : "extension" };
}

export const embeddedSigningContext = (): SigningContext => ({ walletName: "Paydeck wallet", walletPlatform: "embedded" });

export const deeplinkSigningContext = (walletId: string): SigningContext => ({ walletName: walletId.slice(0, 60), walletPlatform: "deeplink" });

/**
 * The wallet the payer will sign with, sent with a Jupiter order request so the server can pick the route set (D-48).
 * Embedded wins. Otherwise one injected catalog wallet, or the remembered wallet when it is among several, or the remembered
 * wallet on a phone with no injected wallet (deeplink). Anything else is left out and the server keeps all routes.
 */
export function orderWalletId(input: { embedded: boolean; injected: readonly Pick<Wallet, "name">[]; rememberedId: SupportedWalletId | null }): SupportedWalletId | "embedded" | undefined {
  if (input.embedded) return "embedded";
  const ids = input.injected.map((w) => findSupportedWallet(w.name)?.id).filter((id): id is SupportedWalletId => id !== undefined);
  if (input.injected.length === 0) return input.rememberedId ?? undefined;
  if (input.rememberedId && ids.includes(input.rememberedId)) return input.rememberedId;
  return input.injected.length === 1 ? ids[0] : undefined;
}
