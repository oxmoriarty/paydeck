import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { executePayment } from "@/lib/payments/service";
import { executeRequestSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/** Forwards the signed transaction to Jupiter /execute. The response is evidence, never settlement. */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.paymentExecute, subject: user.id }]))) return errors.rateLimited();

  const parsed = executeRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();

  try {
    const result = await executePayment(paymentDeps(), { userId: user.id, ...parsed.data });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    return json({ payment: result.payment });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    console.error("payment_execute_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
