"use client";

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import bs58 from "bs58";

export type SolanaWallet = Wallet;

function supportsSolanaMessageSigning(w: Wallet): boolean {
  return "standard:connect" in w.features && "solana:signMessage" in w.features;
}

/** Lists Wallet Standard wallets that can connect and sign messages. Detection is not proof of compatibility. */
export function listWallets(): SolanaWallet[] {
  return getWallets().get().filter(supportsSolanaMessageSigning);
}

export function onWalletsChange(cb: () => void): () => void {
  const { on } = getWallets();
  const offA = on("register", cb);
  const offB = on("unregister", cb);
  return () => {
    offA();
    offB();
  };
}

export async function connectWallet(wallet: SolanaWallet): Promise<{ address: string; account: WalletAccount }> {
  const connect = wallet.features["standard:connect"] as { connect: () => Promise<{ accounts: readonly WalletAccount[] }> };
  const { accounts } = await connect.connect();
  const account = accounts[0] ?? wallet.accounts[0];
  if (!account) throw new Error("No account returned by wallet");
  return { address: account.address, account };
}

/** Asks the wallet to sign the server issued message. Returns the signature as base58. */
export async function signChallengeMessage(wallet: SolanaWallet, account: WalletAccount, message: string): Promise<string> {
  const feature = (wallet.features as Partial<SolanaSignMessageFeature>)["solana:signMessage"];
  if (!feature) throw new Error("Wallet cannot sign messages");
  const [result] = await feature.signMessage({ account, message: new TextEncoder().encode(message) });
  return bs58.encode(result.signature);
}
