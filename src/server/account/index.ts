import "server-only";
import { PreferenceStore, type RecipientGets } from "@/lib/account/preferences";
import type { Fiat } from "@/lib/market/fx";
import { adminClient } from "@/lib/supabase/admin";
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

/**
 * The Wallet Standard name the account's verified wallet was linked or replaced with (for example "Solflare"), or null.
 * Not a secret. Checkout uses it to open the same wallet app directly on a phone with no injected wallet.
 */
export async function verifiedWalletName(userId: string): Promise<string | null> {
  const { data } = await adminClient().from("wallets").select("wallet_standard_name").eq("user_id", userId).maybeSingle();
  const name = (data as { wallet_standard_name?: unknown } | null)?.wallet_standard_name;
  return typeof name === "string" && name.length > 0 && name.length <= 64 ? name : null;
}
