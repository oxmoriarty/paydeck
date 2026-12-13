import type { Wallet } from "@wallet-standard/base";
import { isMobileUserAgent } from "./supported-wallets";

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
