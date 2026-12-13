import { signerKindFor } from "@/lib/embedded/signer-kind";
import { waitForEmbeddedApi } from "@/features/embedded/bridge";
import { fetchEmbeddedInfo } from "@/features/embedded/info";
import { WRONG_WALLET_MESSAGE } from "./find-signer";

/**
 * Embedded signer adapter, next to find-signer.ts. External wallets keep using the Wallet Standard path in
 * find-signer.ts and wallet-standard.ts; they are never routed through Privy. Guests are always external.
 */
export async function usesEmbeddedSigner(opts: { guest: boolean }): Promise<boolean> {
  if (opts.guest) return false;
  const info = await fetchEmbeddedInfo();
  return info.enabled && signerKindFor({ guest: false, walletKind: info.kind }) === "embedded";
}

async function apiFor(address: string) {
  const api = await waitForEmbeddedApi();
  // Never signs for another address: the account's verified address must be the embedded wallet's address.
  if (api.address() !== address) throw new Error(WRONG_WALLET_MESSAGE);
  return api;
}

/** Signs the server built payment transaction (base64) with the account's embedded wallet. With MFA off there is no extra prompt. */
export async function signOrderWithEmbedded(address: string, transactionBase64: string): Promise<string> {
  return (await apiFor(address)).signTransaction(address, transactionBase64);
}

/** Signs and sends the server built refund transfer. Returns the base58 signature. */
export async function signAndSendWithEmbedded(address: string, transactionBase64: string): Promise<string> {
  return (await apiFor(address)).signAndSend(address, transactionBase64);
}
