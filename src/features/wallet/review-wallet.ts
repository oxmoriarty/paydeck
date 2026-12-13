import { findSupportedWallet, type SupportedWalletId } from "./supported-wallets";

/**
 * Which installed wallet will sign for the account's verified address, decided without any wallet popup (D-49).
 * Pure, so it is unit tested. Only the Wallet Standard accounts list is read (the accounts the site was already
 * authorized for). Nothing here connects to a wallet. The result is a routing hint and a Send time check, never a trust
 * decision: the signer address must still equal the verified wallet and the server still verifies everything.
 */
type InjectedLike = { name: string; accounts: readonly { address: string }[] };

/** Catalog ids (no duplicates) of the injected wallets whose already authorized accounts include the address. */
export function authorizedWalletIds(injected: readonly InjectedLike[], address: string): SupportedWalletId[] {
  const ids = new Set<SupportedWalletId>();
  for (const w of injected) {
    const id = findSupportedWallet(w.name)?.id;
    if (id && w.accounts.some((a) => a.address === address)) ids.add(id);
  }
  return [...ids];
}

export type SigningWalletDecision = { id: SupportedWalletId | null; source: "authorized" | "remembered" | "single" | "none" };

/**
 * 1. Exactly one injected wallet has the verified address authorized: that wallet.
 * 2. Otherwise the remembered wallet, when it is for this address (the caller reads it with the address check) and is still
 *    installed (or nothing is injected: a phone with a wallet app, deeplink).
 * 3. Otherwise the only injected catalog wallet, when there is exactly one injected wallet.
 * 4. Otherwise nothing. The server then falls back to the wallet app the account was linked with.
 */
export function decideSigningWallet(input: { injected: readonly InjectedLike[]; address: string; rememberedId: SupportedWalletId | null }): SigningWalletDecision {
  const authorized = authorizedWalletIds(input.injected, input.address);
  if (authorized.length === 1) return { id: authorized[0], source: "authorized" };
  const installed = input.injected.map((w) => findSupportedWallet(w.name)?.id).filter((id): id is SupportedWalletId => id !== undefined);
  if (input.rememberedId && (input.injected.length === 0 || installed.includes(input.rememberedId))) return { id: input.rememberedId, source: "remembered" };
  if (input.injected.length === 1 && installed.length === 1) return { id: installed[0], source: "single" };
  return { id: null, source: "none" };
}

/** True when the wallet chosen at Review is still installed and still has the verified address authorized. */
export function reviewedWalletStillValid(reviewedId: SupportedWalletId | null, injected: readonly InjectedLike[], address: string): boolean {
  return reviewedId !== null && authorizedWalletIds(injected, address).includes(reviewedId);
}

/** At Send: the wallet chosen at Review when it is still valid, otherwise decided again from what is installed now. */
export function signerWalletIdForSend(input: { reviewedId: SupportedWalletId | null; injected: readonly InjectedLike[]; address: string; rememberedId: SupportedWalletId | null }): SupportedWalletId | null {
  if (reviewedWalletStillValid(input.reviewedId, input.injected, input.address)) return input.reviewedId;
  return decideSigningWallet(input).id;
}

export const REQUOTE_NOTICE = "The quote was updated for your wallet. Review it and press Send.";

/**
 * Phantom adds Lighthouse assertions to a transaction, which a JupiterZ order cannot carry because a market maker signed the
 * quoted message. When Phantom is about to sign a JupiterZ order, the wallet is not opened: a fresh order without JupiterZ is
 * requested and shown, and the payer presses Send again. `alreadyRequoted` stops a loop if the fresh order still says jupiterz.
 */
export function needsPhantomRequote(input: { walletId: SupportedWalletId | null; router: string | null | undefined; alreadyRequoted: boolean }): boolean {
  return input.walletId === "phantom" && input.router === "jupiterz" && !input.alreadyRequoted;
}
