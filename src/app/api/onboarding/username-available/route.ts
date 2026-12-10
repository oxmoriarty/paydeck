import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { adminClient } from "@/lib/supabase/admin";
import { checkUsername } from "@/lib/validation/username";
import { currentUser, isEmailVerified } from "@/server/services/session";
import { rateLimitStore } from "@/server/services/rate-limit-store";

// Signed in, email verified users only, so the endpoint is not an open username directory.
export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!isEmailVerified(user)) return errors.forbidden();

  const env = serverEnv();
  const allowed = await checkRateLimits(rateLimitStore(), [
    { policy: POLICIES.usernameAvailability, subject: user.id },
    { policy: POLICIES.usernameAvailability, subject: hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers)) },
  ]);
  if (!allowed) return errors.rateLimited();

  const value = new URL(request.url).searchParams.get("username") ?? "";
  const check = checkUsername(value);
  if (!check.ok) return json({ available: false, reason: check.reason });

  const { data } = await adminClient().from("profiles").select("id").eq("username_normalized", check.normalized).maybeSingle();
  return json({ available: !data });
}
