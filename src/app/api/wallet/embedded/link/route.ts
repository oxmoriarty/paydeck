import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { logError } from "@/lib/log";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { adminClient } from "@/lib/supabase/admin";
import { embeddedLinkSchema } from "@/lib/validation/schemas";
import { supabaseChallengeRepo } from "@/server/repositories/challenges";
import { embeddedWalletsConfig, walletKindAvailable } from "@/server/embedded";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser, isEmailVerified } from "@/server/services/session";
import { verifyChallenge } from "@/server/services/wallet-challenge";

const FAILED = { error: "verification_failed", message: "Wallet verification failed. Request a new message and try again." };

/**
 * Links an Openfort embedded wallet as the account's one wallet (onboarding). Independent checks, all server side:
 *  1. The wallet signed a single use challenge issued to THIS account and address (the same proof external wallets give,
 *     verified as an Ed25519 signature over the SIWS message against the address). A browser claim alone is never accepted.
 *  2. The address is free and the account has no wallet yet (unique constraints, same as external wallets).
 * Paydeck has no Openfort server credential, so it cannot ask Openfort whether the address is one of its wallets. The
 * signature proves control of the key. Marking an external wallet as embedded would only change which signer the
 * owner's own browser uses, and a signer that cannot sign for that address fails closed.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const cfg = embeddedWalletsConfig();
  if (!cfg.enabled || !(await walletKindAvailable())) return json({ error: "not_found", message: "Not available." }, 404);

  const ipHash = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.walletVerifyIp, subject: ipHash }]))) return errors.rateLimited();

  const parsed = embeddedLinkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const body = parsed.data;

  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!isEmailVerified(user)) return errors.forbidden();
  const db = adminClient();
  const { data: profile } = await db.from("profiles").select("id").eq("id", user.id).maybeSingle();
  if (!profile) return errors.forbidden();
  const { data: existing } = await db.from("wallets").select("id").eq("user_id", user.id).maybeSingle();
  if (existing) return errors.forbidden();

  const result = await verifyChallenge({
    repo: supabaseChallengeRepo,
    config: { domain: env.SIWS_DOMAIN, uri: env.SIWS_URI, secret: env.RATE_LIMIT_SECRET },
    address: body.walletAddress,
    challengeId: body.challengeId,
    nonce: body.nonce,
    signature: body.signature,
    deferConsumeFor: [],
  });
  if (!result.ok || result.challenge.purpose !== "signup" || result.challenge.user_id !== user.id) {
    await recordAudit({ type: "wallet_verify_failed", actorUserId: user.id, ipHash, metadata: { purpose: "signup", kind: "embedded" } });
    return json(FAILED, 400);
  }

  const { error } = await db.from("wallets").insert({
    user_id: user.id,
    address: result.challenge.wallet_address,
    verified_at: new Date().toISOString(),
    wallet_standard_name: "Paydeck wallet",
    wallet_kind: "embedded",
  });
  if (error) {
    if (error.code === "23505") return json({ error: "wallet_unavailable", message: "This wallet cannot be linked to your account." }, 409);
    logError("embedded_wallet_insert_failed", { code: error.code });
    return errors.server();
  }
  await recordAudit({ type: "wallet_linked", actorUserId: user.id, ipHash, metadata: { purpose: "signup", kind: "embedded" } });
  return json({ ok: true });
}
