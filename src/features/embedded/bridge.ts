/**
 * Hand off between normal Paydeck screens and the lazily loaded Openfort host. This file must never import Openfort:
 * it is bundled with ordinary screens. The host (openfort-host.tsx) registers an API here once Openfort is loaded and the
 * signed in account has an embedded wallet (or is creating one). Screens await it only when they need to sign.
 *
 * Only sign-only operations exist here. There is no send, no fund and no swap call: Paydeck builds every transaction on
 * its server and submits it through its own server paths.
 */
export type CreateWalletOptions = {
  /** Passkey recovery is the default. "password" is the fallback the person chooses when passkeys are not available. */
  recovery?: "passkey" | "password";
};

export type EmbeddedApi = {
  /** The embedded Solana wallet address Openfort holds for this account, or null if there is none yet. */
  address(): string | null;
  /** How the wallet is recovered, when known. */
  recoveryMethod(): "passkey" | "password" | null;
  /** Creates the account's embedded Solana wallet (passkey recovery by default) and returns its address. */
  createWallet(opts?: CreateWalletOptions): Promise<string>;
  /** Signs the server issued message. Returns the signature as base58 (same as external wallets). */
  signMessage(address: string, message: string): Promise<string>;
  /** Signs, without sending, a server built transaction (base64 in, base64 out with the signature in place). */
  signTransaction(address: string, transactionBase64: string): Promise<string>;
  /** Exports the private key after Openfort's own verification. Shown to the owner only, never sent to Paydeck's server. */
  exportKey(address: string): Promise<string>;
  /** Ends the Openfort session on this device (called when the Paydeck session ends). */
  signOut(): Promise<void>;
};

let current: EmbeddedApi | null = null;
let version = 0;
const listeners = new Set<() => void>();

export function registerEmbeddedApi(api: EmbeddedApi | null): void {
  current = api;
  notifyEmbeddedChanged();
}

/** Tells subscribed screens that something they display changed. */
export function notifyEmbeddedChanged(): void {
  version += 1;
  for (const l of listeners) l();
}

export function embeddedVersion(): number {
  return version;
}

export function getEmbeddedApi(): EmbeddedApi | null {
  return current;
}

export function subscribeEmbeddedApi(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const EMBEDDED_NOT_READY = "Your Paydeck wallet is still loading. Wait a moment and try again.";

/** Resolves with the registered API, or rejects after `timeoutMs`. */
export function waitForEmbeddedApi(timeoutMs = 15000): Promise<EmbeddedApi> {
  if (current) return Promise.resolve(current);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(EMBEDDED_NOT_READY));
    }, timeoutMs);
    const off = subscribeEmbeddedApi(() => {
      if (current) {
        clearTimeout(timer);
        off();
        resolve(current);
      }
    });
  });
}
