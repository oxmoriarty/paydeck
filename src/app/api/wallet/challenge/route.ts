import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { isRecentSignIn, REAUTH_REQUIRED } from "@/lib/security/recent-auth";
import { isValidSolanaAddress } from "@/lib/solana/siws";
import { adminClient } from "@/lib/supabase/admin";
import { challengeRequestSchema } from "@/lib/validation/schemas";
import { supabaseChallengeRepo } from "@/server/repositories/challenges";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser, isEmailVerified } from "@/server/services/session";
import { issueChallenge } from "@/server/services/wallet-challenge";

export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();

  const parsed = challengeRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isValidSolanaAddress(parsed.data.walletAddress)) return errors.badRequest();
  const { walletAddress, purpose } = parsed.data;

  const ipHash = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  const allowed = await checkRateLimits(rateLimitStore(), [
    { policy: POLICIES.walletChallengeIp, subject: ipHash },
    { policy: POLICIES.walletChallengeWallet, subject: walletAddress },
  ]);
  if (!allowed) {
    await recordAudit({ type: "rate_limited", ipHash, metadata: { route: "wallet-challenge" } });
    return errors.rateLimited();
  }

  let userId: string | null = null;
  if (purpose === "signup") {
    const user = await currentUser();
    if (!user) return errors.unauthorized();
    if (!isEmailVerified(user)) return errors.forbidden();
    const db = adminClient();
    const { data: profile } = await db.from("profiles").select("id").eq("id", user.id).maybeSingle();
    if (!profile) return errors.forbidden();
    const { data: existing } = await db.from("wallets").select("id").eq("user_id", user.id).maybeSingle();
    if (existing) return errors.forbidden();
    userId = user.id;
  }
  if (purpose === "wallet-replace-old" || purpose === "wallet-replace-new" || purpose === "wallet-recovery") {
    const user = await currentUser();
    if (!user) return errors.unauthorized();
    if (!isEmailVerified(user)) return errors.forbidden();
    if (!isRecentSignIn(user.last_sign_in_at, Date.now())) return json(REAUTH_REQUIRED, 403);
    const db = adminClient();
    const { data: current } = await db.from("wallets").select("address").eq("user_id", user.id).maybeSingle();
    if (!current) return errors.forbidden();
    if (purpose === "wallet-replace-old") {
      // The old wallet challenge is only ever issued for the wallet currently linked to this account.
      if (current.address !== walletAddress) return errors.forbidden();
    } else {
      const { data: taken } = await db.from("wallets").select("id").eq("address", walletAddress).maybeSingle();
      if (current.address === walletAddress || taken) {
        return json({ error: "wallet_unavailable", message: "This wallet cannot be linked to your account." }, 409);
      }
    }
    userId = user.id;
  }
  // Login challenges are issued for any valid address so the response does not reveal
  // whether a wallet is linked.

  const challenge = await issueChallenge({
    repo: supabaseChallengeRepo,
    config: { domain: env.SIWS_DOMAIN, uri: env.SIWS_URI, secret: env.RATE_LIMIT_SECRET },
    address: walletAddress,
    purpose,
    userId,
  });
  await recordAudit({ type: "wallet_challenge_issued", actorUserId: userId, ipHash, metadata: { purpose } });
  return json(challenge);
}
