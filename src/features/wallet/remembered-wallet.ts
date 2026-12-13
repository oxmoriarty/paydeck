/**
 * Which wallet app this device last used for the account's verified wallet. Non secret: only the catalog wallet id,
 * the verified address and (when known) the account id are stored, never keys, sessions or signatures. The record has
 * no expiry because it grants nothing. The wallet still has to approve every payment, and the signer address must still
 * equal the verified wallet. Pure helpers take the storage as a parameter so they are unit tested.
 */
import { findSupportedWallet, SUPPORTED_WALLETS, type SupportedWalletId } from "./supported-wallets";
import type { StorageLike } from "./deeplink/flow-store";

export const REMEMBERED_WALLET_KEY = "pd_last_wallet";

export interface RememberedWallet {
  walletId: SupportedWalletId;
  address: string;
  /** Null when the record was saved where the account id is not known (wallet sign in). */
  accountId: string | null;
}

const IDS: readonly string[] = SUPPORTED_WALLETS.map((w) => w.id);

export function parseRememberedWallet(raw: string | null): RememberedWallet | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v.walletId !== "string" || !IDS.includes(v.walletId)) return null;
    if (typeof v.address !== "string" || v.address.length === 0 || v.address.length > 64) return null;
    if (v.accountId !== null && typeof v.accountId !== "string") return null;
    return { walletId: v.walletId as SupportedWalletId, address: v.address, accountId: v.accountId ?? null };
  } catch {
    return null;
  }
}

/** Saves by catalog wallet id or by the Wallet Standard name. Unknown names are not saved. Never throws. */
export function saveRememberedWallet(storage: StorageLike | null, input: { walletId?: string; standardName?: string; address: string; accountId?: string | null }): void {
  if (!storage) return;
  const walletId = input.walletId && IDS.includes(input.walletId) ? input.walletId : input.standardName ? findSupportedWallet(input.standardName)?.id : undefined;
  if (!walletId || !input.address) return;
  try {
    storage.setItem(REMEMBERED_WALLET_KEY, JSON.stringify({ walletId, address: input.address, accountId: input.accountId ?? null }));
  } catch {
    // Storage full or blocked. The picker is shown instead.
  }
}

/**
 * The remembered wallet id, only when the record is for this verified address and this account. A record saved without
 * an account id still matches by address, which belongs to exactly one account.
 */
export function readRememberedWalletId(storage: StorageLike | null, verifiedAddress: string, accountId: string | null): SupportedWalletId | null {
  if (!storage) return null;
  let rec: RememberedWallet | null = null;
  try {
    rec = parseRememberedWallet(storage.getItem(REMEMBERED_WALLET_KEY));
  } catch {
    return null;
  }
  if (!rec || rec.address !== verifiedAddress) return null;
  if (rec.accountId !== null && accountId !== null && rec.accountId !== accountId) return null;
  return rec.walletId;
}

export function clearRememberedWallet(storage: StorageLike | null): void {
  try {
    storage?.removeItem(REMEMBERED_WALLET_KEY);
  } catch {
    // ignore
  }
}

export type SendRoute =
  | { kind: "injected" }
  | { kind: "deeplink"; walletId: SupportedWalletId }
  | { kind: "picker"; reason: "none-remembered" | "no-deeplink" | "not-mobile" };

/**
 * What Send does when it needs an external wallet.
 * An injected wallet always wins (desktop extension, or Paydeck opened inside a wallet app browser).
 * Otherwise, on a phone, a remembered wallet with a deeplink flow (Phantom, Solflare, Backpack) goes straight to that app.
 * Everything else shows the wallet picker.
 */
export function chooseSendRoute(input: { injectedWalletCount: number; rememberedWalletId: SupportedWalletId | null; mobile: boolean }): SendRoute {
  if (input.injectedWalletCount > 0) return { kind: "injected" };
  if (!input.rememberedWalletId) return { kind: "picker", reason: "none-remembered" };
  if (!SUPPORTED_WALLETS.find((w) => w.id === input.rememberedWalletId)?.deeplink) return { kind: "picker", reason: "no-deeplink" };
  if (!input.mobile) return { kind: "picker", reason: "not-mobile" };
  return { kind: "deeplink", walletId: input.rememberedWalletId };
}

/** The device record wins. Otherwise the wallet name the server stored when the wallet was linked or replaced. */
export function resolveRememberedWalletId(local: SupportedWalletId | null, serverStandardName: string | null | undefined): SupportedWalletId | null {
  return local ?? (serverStandardName ? findSupportedWallet(serverStandardName)?.id ?? null : null);
}
