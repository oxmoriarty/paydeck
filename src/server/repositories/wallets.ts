import "server-only";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Calls the replace_wallet SQL function (service role only). It consumes the challenge, swaps the
 * wallet and writes the audit row in one transaction. Returns the function's status string.
 */
export async function replaceWallet(args: {
  userId: string;
  challengeId: string;
  nonceHash: string;
  newAddress: string;
  walletName: string | null;
  ipHash: string;
}): Promise<string> {
  const { data, error } = await adminClient().rpc("replace_wallet", {
    p_user_id: args.userId,
    p_challenge_id: args.challengeId,
    p_nonce_hash: args.nonceHash,
    p_new_address: args.newAddress,
    p_wallet_name: args.walletName,
    p_ip_hash: args.ipHash,
  });
  if (error) throw new Error("wallet_replace_failed");
  return String((data as { status?: string } | null)?.status ?? "challenge_invalid");
}
