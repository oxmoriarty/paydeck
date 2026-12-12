import "server-only";
import { PreferenceStore } from "@/lib/account/preferences";
import type { Fiat } from "@/lib/market/fx";
import { supabaseRpc } from "@/server/payments";

export function preferenceStore(): PreferenceStore {
  return new PreferenceStore(supabaseRpc);
}

/** The account's preferred currency (USD by default). Use this for any server side currency default. */
export function preferredCurrency(userId: string): Promise<Fiat> {
  return preferenceStore().getCurrency(userId);
}
