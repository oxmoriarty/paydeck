import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import type { ChallengeRepo, ChallengeRow } from "@/server/services/wallet-challenge";

export const supabaseChallengeRepo: ChallengeRepo = {
  async insert(row) {
    const { error } = await adminClient().from("wallet_challenges").insert(row);
    if (error) throw new Error("challenge_insert_failed");
  },
  async find(id) {
    const { data, error } = await adminClient().from("wallet_challenges").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error("challenge_read_failed");
    return (data as ChallengeRow | null) ?? null;
  },
  async consume({ id, nonceHash, address, purpose }) {
    const { data, error } = await adminClient().rpc("consume_wallet_challenge", {
      p_id: id,
      p_nonce_hash: nonceHash,
      p_wallet_address: address,
      p_purpose: purpose,
    });
    if (error) throw new Error("challenge_consume_failed");
    const row = data as ChallengeRow | null;
    // A plpgsql function returning a composite yields an all null row when nothing matched.
    return row && row.id ? row : null;
  },
};
