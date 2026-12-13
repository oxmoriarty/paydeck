import "server-only";
import { embeddedConfig, parseWalletKind, type EmbeddedConfig, type WalletKind } from "@/lib/embedded/config";
import { adminClient } from "@/lib/supabase/admin";

export function embeddedWalletsConfig(): EmbeddedConfig {
  return embeddedConfig(process.env);
}

/**
 * The account's wallet kind. 'external' when the column does not exist yet, when the row is missing or on any
 * read problem: external is the safe default because it changes nothing about how the account works today.
 */
export async function walletKindFor(userId: string): Promise<WalletKind> {
  const { data, error } = await adminClient().from("wallets").select("wallet_kind").eq("user_id", userId).maybeSingle();
  if (error || !data) return "external";
  return parseWalletKind((data as { wallet_kind?: unknown }).wallet_kind);
}

/** Whether the database can store the wallet kind (the migration is applied). Without it Create a wallet stays hidden. */
export async function walletKindAvailable(): Promise<boolean> {
  const { error } = await adminClient().from("wallets").select("wallet_kind").limit(1);
  // An undefined column (42703, migration not applied) and any other read error both mean: not available.
  return !error;
}
