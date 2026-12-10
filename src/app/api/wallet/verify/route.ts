import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { isRecentSignIn, REAUTH_REQUIRED } from "@/lib/security/recent-auth";
import { clientIp, hashIp } from "@/lib/security/ip";
import { adminClient } from "@/lib/supabase/admin";
import { sessionClient } from "@/lib/supabase/server";
import { verifyRequestSchema } from "@/lib/validation/schemas";
import { supabaseChallengeRepo } from "@/server/repositories/challenges";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser, isEmailVerified } from "@/server/services/session";
import { verifyChallenge } from "@/server/services/wallet-challenge";
import { logError } from "@/lib/log";
import { replaceWallet } from "@/server/repositories/wallets";

const FAILED = { error: "verification_failed", message: "Wallet verification failed. Request a new message and try again." };

export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();

  const ipHash = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.walletVerifyIp, subject: ipHash }]))) {
    return errors.rateLimited();
  }

  const parsed = verifyRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const body = parsed.data;

  const result = await verifyChallenge({
    repo: supabaseChallengeRepo,
    config: { domain: env.SIWS_DOMAIN, uri: env.SIWS_URI, secret: env.RATE_LIMIT_SECRET },
    address: body.walletAddress,
    challengeId: body.challengeId,
    nonce: body.nonce,
    signature: body.signature,
    // Wallet replacement is consumed atomically inside the replace_wallet SQL function.
    deferConsumeFor: ["wallet-link"],
  });
  if (!result.ok) {
    await recordAudit({ type: "wallet_verify_failed", ipHash });
    return json(FAILED, 400);
  }
  const { challenge } = result;
  const db = adminClient();

  if (challenge.purpose === "signup") {
    const user = await currentUser();
    // The challenge is bound to the account that requested it.
    if (!user || !isEmailVerified(user) || user.id !== challenge.user_id) {
      await recordAudit({ type: "wallet_verify_failed", ipHash, metadata: { purpose: "signup" } });
      return json(FAILED, 400);
    }
    const { error } = await db.from("wallets").insert({
      user_id: user.id,
      address: challenge.wallet_address,
      verified_at: new Date().toISOString(),
      wallet_standard_name: body.walletName ?? null,
    });
    if (error) {
      if (error.code === "23505") {
        return json({ error: "wallet_unavailable", message: "This wallet cannot be linked to your account." }, 409);
      }
      logError("wallet_insert_failed", { code: error.code });
      return errors.server();
    }
    await recordAudit({ type: "wallet_linked", actorUserId: user.id, ipHash, metadata: { purpose: "signup" } });
    return json({ ok: true });
  }

  if (challenge.purpose === "login") {
    const { data: wallet } = await db.from("wallets").select("user_id").eq("address", challenge.wallet_address).maybeSingle();
    if (!wallet) {
      await recordAudit({ type: "login_failed", ipHash, metadata: { method: "wallet" } });
      return json(FAILED, 400);
    }
    const { data: auth } = await db.auth.admin.getUserById(wallet.user_id as string);
    const authUser = auth.user;
    // Wallet login never bypasses email verification and never creates a profile.
    if (!authUser?.email || !authUser.email_confirmed_at) {
      await recordAudit({ type: "login_failed", ipHash, metadata: { method: "wallet" } });
      return json(FAILED, 400);
    }
    // Establish a session server side from a one time token for the verified owner.
    const { data: link, error: linkError } = await db.auth.admin.generateLink({ type: "magiclink", email: authUser.email });
    const tokenHash = link?.properties?.hashed_token;
    if (linkError || !tokenHash) {
      logError("wallet_session_link_failed");
      return errors.server();
    }
    const supabase = await sessionClient();
    const { error: otpError } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
    if (otpError) {
      logError("wallet_session_verify_failed");
      return errors.server();
    }
    await recordAudit({ type: "login_success", actorUserId: authUser.id, ipHash, metadata: { method: "wallet" } });
    return json({ ok: true });
  }

  if (challenge.purpose === "wallet-link") {
    const user = await currentUser();
    if (!user || !isEmailVerified(user) || user.id !== challenge.user_id) {
      await recordAudit({ type: "wallet_verify_failed", ipHash, metadata: { purpose: "wallet-link" } });
      return json(FAILED, 400);
    }
    if (!isRecentSignIn(user.last_sign_in_at, Date.now())) {
      await recordAudit({ type: "wallet_replace_failed", actorUserId: user.id, ipHash, metadata: { reason: "reauth_required" } });
      return json(REAUTH_REQUIRED, 403);
    }
    let outcome: string;
    try {
      outcome = await replaceWallet({
        userId: user.id,
        challengeId: challenge.id,
        nonceHash: challenge.nonce_hash,
        newAddress: challenge.wallet_address,
        walletName: body.walletName ?? null,
        ipHash,
      });
    } catch {
      logError("wallet_replace_failed");
      return errors.server();
    }
    if (outcome === "replaced") return json({ ok: true });
    await recordAudit({ type: "wallet_replace_failed", actorUserId: user.id, ipHash, metadata: { reason: outcome } });
    if (outcome === "wallet_unavailable" || outcome === "same_wallet") {
      return json({ error: "wallet_unavailable", message: "This wallet cannot be linked to your account." }, 409);
    }
    return json(FAILED, 400);
  }

  return json(FAILED, 400);
}
