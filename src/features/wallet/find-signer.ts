import type { Wallet, WalletAccount } from "@wallet-standard/base";

type ConnectFeature = { connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly WalletAccount[] }> };
export type Signer = { wallet: Wallet; account: WalletAccount };

export const WRONG_WALLET_MESSAGE = "Connect the wallet linked to your Paydeck account to pay.";

async function connectFor(wallet: Wallet, address: string, silent: boolean): Promise<WalletAccount | null> {
  const feature = wallet.features["standard:connect"] as ConnectFeature | undefined;
  if (!feature) return null;
  const { accounts } = await feature.connect(silent ? { silent: true } : undefined);
  return accounts.find((a) => a.address === address) ?? wallet.accounts.find((a) => a.address === address) ?? null;
}

/**
 * Finds the wallet that signs for the account's verified address. Never substitutes another address.
 * 1. A wallet whose already authorized account matches is connected (its own popup is the only prompt).
 * 2. Otherwise each wallet is probed silently (no popup) for the address.
 * 3. Otherwise the first wallet is connected with its own prompt, and the result must match.
 * Returns null only when there are no wallets at all (the caller then shows the wallet picker fallback).
 */
export async function findSignerForAddress(wallets: readonly Wallet[], address: string): Promise<Signer | null> {
  if (wallets.length === 0) return null;
  const authorized = wallets.find((w) => w.accounts.some((a) => a.address === address));
  if (authorized) {
    const account = await connectFor(authorized, address, false);
    if (!account) throw new Error(WRONG_WALLET_MESSAGE);
    return { wallet: authorized, account };
  }
  for (const wallet of wallets) {
    try {
      const account = await connectFor(wallet, address, true);
      if (account) return { wallet, account };
    } catch {
      // A wallet that refuses a silent connect is skipped. Nothing is shown.
    }
  }
  const account = await connectFor(wallets[0], address, false);
  if (!account) throw new Error(WRONG_WALLET_MESSAGE);
  return { wallet: wallets[0], account };
}

/** Guest: the first compliant wallet is connected with its own prompt and its account is the payer. */
export async function connectFirstWallet(wallets: readonly Wallet[]): Promise<Signer | null> {
  const wallet = wallets[0];
  if (!wallet) return null;
  const feature = wallet.features["standard:connect"] as ConnectFeature;
  const { accounts } = await feature.connect();
  const account = accounts[0] ?? wallet.accounts[0];
  if (!account) throw new Error("No account returned by wallet");
  return { wallet, account };
}
