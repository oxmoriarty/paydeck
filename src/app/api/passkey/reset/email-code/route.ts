import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { sessionClient } from "@/lib/supabase/server";
import { guardPasskeyReset } from "@/server/passkey/reset-guard";
import { rateLimitStore } from "@/server/services/rate-limit-store";

/** Step 1 of a passkey check reset: a one time code to the REGISTERED email (never taken from the request). Same limit as wallet recovery. */
export async function POST(request: Request) {
  const g = await guardPasskeyReset(request);
  if (g instanceof Response) return g;
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.recoveryEmailCodeUser, subject: g.userId }]))) return errors.rateLimited();
  const supabase = await sessionClient();
  const { error } = await supabase.auth.signInWithOtp({ email: g.email, options: { shouldCreateUser: false } });
  if (error) {
    logError("passkey_reset_email_code_failed", { code: error.code ?? null });
    return errors.server();
  }
  return json({
    ok: true,
    message: "A code was requested for your registered email. If email delivery is not set up for this project, it will not arrive.",
  });
}
