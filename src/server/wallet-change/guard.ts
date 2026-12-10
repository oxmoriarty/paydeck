import "server-only";
import type { User } from "@supabase/supabase-js";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { hashIp, trustedClientIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { isRecentSignIn, REAUTH_REQUIRED } from "@/lib/security/recent-auth";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser, isEmailVerified } from "@/server/services/session";

/**
 * Common gate for wallet change routes: same origin, rate limit, signed in, verified email and (when
 * `fresh` is set) a sign in within the last 15 minutes.
 */
export async function guardWalletChange(request: Request, opts: { fresh: boolean }): Promise<{ user: User; ipHash: string } | Response> {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const ipHash = hashIp(env.RATE_LIMIT_SECRET, trustedClientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.walletVerifyIp, subject: ipHash }]))) return errors.rateLimited();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!isEmailVerified(user)) return errors.forbidden();
  if (opts.fresh && !isRecentSignIn(user.last_sign_in_at, Date.now())) return json(REAUTH_REQUIRED, 403);
  return { user, ipHash };
}
