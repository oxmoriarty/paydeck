"use client";

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { SolanaSignAndSendTransactionFeature, SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import bs58 from "bs58";
import { publicNetwork, walletChainFor } from "@/lib/solana/network";
import { assertRefundCapable } from "@/lib/wallet/refund-capability";
import { filterApprovedWallets } from "./supported-wallets";

export type SolanaWallet = Wallet;

function supportsSolanaMessageSigning(w: Wallet): boolean {
  return "standard:connect" in w.features && "solana:signMessage" in w.features;
}

/** Lists approved Wallet Standard wallets that can connect and sign messages. Detection is not proof of compatibility. */
export function listWallets(): SolanaWallet[] {
  return filterApprovedWallets(getWallets().get().filter(supportsSolanaMessageSigning));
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

function supportsTransactionSigning(w: Wallet): boolean {
  return "standard:connect" in w.features && "solana:signTransaction" in w.features;
}

/** Wallets that can connect and sign transactions (needed to pay). Detection is not proof of compatibility. */
export function listPayingWallets(): SolanaWallet[] {
  return filterApprovedWallets(getWallets().get().filter(supportsTransactionSigning));
}

/**
 * Asks the wallet to sign (not send) the server built transaction. The signed bytes go back to the
 * backend, which forwards them to Jupiter /execute. Uses the Wallet Standard `solana:signTransaction` feature.
 */
export async function signOrderTransaction(wallet: SolanaWallet, account: WalletAccount, transactionBase64: string): Promise<string> {
  const feature = (wallet.features as Partial<SolanaSignTransactionFeature>)["solana:signTransaction"];
  if (!feature) throw new Error("Wallet cannot sign transactions");
  const bytes = Uint8Array.from(atob(transactionBase64), (c) => c.charCodeAt(0));
  const [result] = await feature.signTransaction({ account, transaction: bytes, chain: walletChainFor(publicNetwork()) });
  let binary = "";
  for (const b of result.signedTransaction) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Every approved, connectable Solana wallet that can sign transactions or send them. Refund capability is shown per wallet, never substituted. */
export function listRefundWallets(): SolanaWallet[] {
  return filterApprovedWallets(
    getWallets()
      .get()
      .filter((w) => "standard:connect" in w.features && ("solana:signAndSendTransaction" in w.features || "solana:signTransaction" in w.features)),
  );
}

/**
 * Asks the wallet to sign and broadcast the server built refund transaction. Returns the signature as
 * base58. The backend still verifies the finalized transfer independently, so this value only says where to look.
 */
export async function signAndSendRefund(wallet: SolanaWallet, account: WalletAccount, transactionBase64: string): Promise<string> {
  assertRefundCapable(wallet.name, wallet);
  const feature = (wallet.features as Partial<SolanaSignAndSendTransactionFeature>)["solana:signAndSendTransaction"];
  if (!feature) throw new Error("Wallet cannot send transactions");
  const bytes = Uint8Array.from(atob(transactionBase64), (c) => c.charCodeAt(0));
  const [result] = await feature.signAndSendTransaction({ account, transaction: bytes, chain: walletChainFor(publicNetwork()) });
  return bs58.encode(result.signature);
}
