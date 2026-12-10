import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { sessionClient } from "@/lib/supabase/server";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { guardWalletChange } from "@/server/wallet-change/guard";

/**
 * Step 3 of recovery, part one. Asks Supabase Auth to send a one time code to the REGISTERED email of the
 * signed in account. The address is never taken from the request. Delivery depends on the project's SMTP
 * setup, so the answer never claims the email arrived.
 */
export async function POST(request: Request) {
  const g = await guardWalletChange(request, { fresh: true });
  if (g instanceof Response) return g;
  if (!g.user.email) return errors.forbidden();
  // Each call sends an email to the account owner, so cap it per account regardless of IP.
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.recoveryEmailCodeUser, subject: g.user.id }]))) return errors.rateLimited();
  const supabase = await sessionClient();
  const { error } = await supabase.auth.signInWithOtp({ email: g.user.email, options: { shouldCreateUser: false } });
  if (error) {
    logError("recovery_email_code_failed", { code: error.code ?? null });
    return errors.server();
  }
  return json({
    ok: true,
    message: "A code was requested for your registered email. If email delivery is not set up for this project, it will not arrive.",
  });
}
