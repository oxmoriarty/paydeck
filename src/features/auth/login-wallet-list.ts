/** Wallets offered on the log in page, in display order, and where their own official logo file lives. Pure, unit tested. */
import { SUPPORTED_WALLETS, type SupportedWallet, type SupportedWalletId } from "@/features/wallet/supported-wallets";

export const LOGIN_WALLET_ORDER: readonly SupportedWalletId[] = ["phantom", "solflare", "backpack", "jupiter", "trust"];

/**
 * Official logo files from each wallet's own brand kit (see public/brand/wallets/README.md), served same-origin.
 * Trust Wallet has no logo file here: its kit only has logos that include the wordmark. A detected Trust Wallet shows
 * the icon the wallet itself provides, otherwise a neutral wallet icon is shown.
 */
export const WALLET_LOGO: Partial<Record<SupportedWalletId, string>> = {
  phantom: "/brand/wallets/phantom.svg",
  solflare: "/brand/wallets/solflare.svg",
  backpack: "/brand/wallets/backpack.svg",
  jupiter: "/brand/wallets/jupiter.svg",
};

export function loginWallets(): SupportedWallet[] {
  return LOGIN_WALLET_ORDER.map((id) => SUPPORTED_WALLETS.find((w) => w.id === id)!);
}
