import "server-only";
import type { User } from "@supabase/supabase-js";
import { adminClient } from "@/lib/supabase/admin";
import { isEmailVerified } from "./session";

export type OnboardingState =
  | { stage: "verify_email" }
  | { stage: "profile" }
  | { stage: "wallet"; username: string; accountType: "personal" | "merchant" }
  | { stage: "complete"; username: string; accountType: "personal" | "merchant"; walletAddress: string };

/** Derives onboarding progress from stored facts. Wallet access requires a verified email first. */
export async function onboardingState(user: User): Promise<OnboardingState> {
  if (!isEmailVerified(user)) return { stage: "verify_email" };
  const db = adminClient();
  const { data: profile } = await db
    .from("profiles")
    .select("username, account_type")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile) return { stage: "profile" };
  const { data: wallet } = await db.from("wallets").select("address").eq("user_id", user.id).maybeSingle();
  const base = { username: profile.username as string, accountType: profile.account_type as "personal" | "merchant" };
  if (!wallet) return { stage: "wallet", ...base };
  return { stage: "complete", ...base, walletAddress: wallet.address as string };
}
