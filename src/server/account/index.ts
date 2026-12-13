import "server-only";
import { PreferenceStore, type RecipientGets } from "@/lib/account/preferences";
import type { Fiat } from "@/lib/market/fx";
import { supabaseRpc } from "@/server/payments";

export function preferenceStore(): PreferenceStore {
  return new PreferenceStore(supabaseRpc);
}

/** The account's preferred currency (USD by default). Use this for any server side currency default. */
export function preferredCurrency(userId: string): Promise<Fiat> {
  return preferenceStore().getCurrency(userId);
}

/** The account's default for what the recipient gets (send as is unless saved otherwise, convert to USDC while the migration is not applied). */
export function recipientGetsDefault(userId: string): Promise<RecipientGets> {
  return preferenceStore().getRecipientGets(userId);
}

/** Whether Send as is may be used: false until the embedded wallets migration is applied. Checked on the server for every order. */
export function sendAsIsAvailable(userId: string): Promise<boolean> {
  return preferenceStore().recipientGetsAvailable(userId);
}
