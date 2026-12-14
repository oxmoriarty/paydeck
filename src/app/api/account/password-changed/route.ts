import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { passwordChangedEmail, sendSecurityEmail } from "@/lib/notify/security-email";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/**
 * Called by the reset form after the password was updated. Emails the signed-in user a security alert.
 * Nothing from the client body is used. The status is reported honestly: not_configured means SMTP is unset.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!user.email) return json({ status: "failed" });
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.passwordChangedAlert, subject: user.id }]))) {
    return errors.rateLimited();
  }
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const status = await sendSecurityEmail(passwordChangedEmail({ to: user.email, resetUrl: `${base}/reset-password` }));
  return json({ status });
}
