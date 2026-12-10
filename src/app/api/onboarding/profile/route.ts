import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { adminClient } from "@/lib/supabase/admin";
import { profileRequestSchema } from "@/lib/validation/schemas";
import { checkUsername } from "@/lib/validation/username";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser, isEmailVerified } from "@/server/services/session";
import { logError } from "@/lib/log";

export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();

  const user = await currentUser();
  if (!user) return errors.unauthorized();
  // Wallet connection must never bypass email verification.
  if (!isEmailVerified(user)) return errors.forbidden();

  const ipHash = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.onboardingProfile, subject: user.id }]))) {
    return errors.rateLimited();
  }

  const parsed = profileRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const check = checkUsername(parsed.data.username);
  if (!check.ok) return errors.badRequest();

  const db = adminClient();
  const { error } = await db.from("profiles").insert({
    id: user.id,
    username: parsed.data.username.trim(),
    username_normalized: check.normalized,
    account_type: parsed.data.accountType,
    display_name: parsed.data.displayName || null,
  });
  if (error) {
    if (error.code === "23505") {
      return json({ error: "username_taken", message: "That username is not available." }, 409);
    }
    logError("profile_insert_failed", { code: error.code });
    return errors.server();
  }

  if (parsed.data.accountType === "merchant") {
    const { error: merchantError } = await db
      .from("merchant_profiles")
      .insert({ user_id: user.id, business_name: parsed.data.businessName });
    if (merchantError) {
      // Roll back so the user can retry onboarding with a consistent state.
      await db.from("profiles").delete().eq("id", user.id);
      logError("merchant_profile_insert_failed", { code: merchantError.code });
      return errors.server();
    }
  }

  await recordAudit({
    type: "profile_created",
    actorUserId: user.id,
    ipHash,
    metadata: { accountType: parsed.data.accountType },
  });
  return json({ ok: true }, 201);
}
