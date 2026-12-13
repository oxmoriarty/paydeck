/**
 * Hand off between normal Paydeck screens and the lazily loaded Privy host. This file must never import Privy:
 * it is bundled with ordinary screens. The host (privy-host.tsx) registers an API here once Privy is loaded and the
 * signed in account has an embedded wallet (or is creating one). Screens await it only when they need to sign.
 */
export type EmbeddedApi = {
  /** The embedded Solana wallet address Privy holds for this account, or null if there is none yet. */
  address(): string | null;
  /** Creates the account's embedded Solana wallet and returns its address. */
  createWallet(): Promise<string>;
  /** Signs the server issued message. Returns the signature as base58 (same as external wallets). */
  signMessage(address: string, message: string): Promise<string>;
  /** Signs, without sending, a server built transaction (base64 in, base64 out). */
  signTransaction(address: string, transactionBase64: string): Promise<string>;
  /** Signs and broadcasts a server built transaction. Returns the signature as base58. */
  signAndSend(address: string, transactionBase64: string): Promise<string>;
  /** Opens Privy's own key export screen. The key is shown inside Privy's iframe, never to Paydeck. */
  exportWallet(address: string): Promise<void>;
  mfa: {
    passkeyEnrolled(): boolean;
    /** Links a passkey if needed and enrolls it as wallet MFA. */
    enrollPasskey(): Promise<void>;
    /** Removes passkey MFA. Privy requires the passkey verification first. */
    unenrollPasskey(): Promise<void>;
  };
};

let current: EmbeddedApi | null = null;
let version = 0;
const listeners = new Set<() => void>();

export function registerEmbeddedApi(api: EmbeddedApi | null): void {
  current = api;
  notifyEmbeddedChanged();
}

/** Tells subscribed screens that something they display (for example the MFA state) changed. */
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
