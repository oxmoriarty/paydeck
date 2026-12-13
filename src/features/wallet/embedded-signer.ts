import { signerKindFor } from "@/lib/embedded/signer-kind";
import { waitForEmbeddedApi } from "@/features/embedded/bridge";
import { fetchEmbeddedInfo } from "@/features/embedded/info";
import { passkeyAssertionForSend, type AssertionBody } from "@/features/passkey/webauthn-client";
import { WRONG_WALLET_MESSAGE } from "./find-signer";

/**
 * Embedded signer adapter, next to find-signer.ts. External wallets keep using the Wallet Standard path in
 * find-signer.ts and wallet-standard.ts; they are never routed through Openfort. Guests are always external.
 */
export async function usesEmbeddedSigner(opts: { guest: boolean }): Promise<boolean> {
  if (opts.guest) return false;
  const info = await fetchEmbeddedInfo();
  return info.enabled && signerKindFor({ guest: false, walletKind: info.kind }) === "embedded";
}

async function apiFor(address: string) {
  const api = await waitForEmbeddedApi();
  // Never signs for another address: the account's verified address must be the embedded wallet's address.
  const mine = api.address();
  if (mine !== address) throw new Error(WRONG_WALLET_MESSAGE);
  return api;
}

/**
 * Signs the server built transaction (base64) with the account's embedded wallet. Sign-only: the returned transaction has
 * the embedded signature in its slot and an unchanged message. Used for payments (Jupiter /execute, direct USDC, Send as
 * is, Solana Pay transfers) and for refunds. Nothing is broadcast from the browser.
 */
export async function signOrderWithEmbedded(address: string, transactionBase64: string): Promise<string> {
  return (await apiFor(address)).signTransaction(address, transactionBase64);
}

/**
 * Paydeck's own passkey check at Send. When the owner turned it on, a fresh assertion bound to this payment or refund
 * reference is collected BEFORE signing and sent with the request, and the server verifies it. Returns undefined when the
 * check is off. Protects the Send action, not the wallet key.
 */
export async function passkeyForSendIfRequired(reference: string): Promise<AssertionBody | undefined> {
  const info = await fetchEmbeddedInfo();
  if (!info.enabled || info.kind !== "embedded" || info.passkeyCheck !== true) return undefined;
  return passkeyAssertionForSend(reference);
}
