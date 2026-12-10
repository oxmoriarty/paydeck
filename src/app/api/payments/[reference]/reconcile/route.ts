import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { reconcilePayment } from "@/lib/payments/service";
import { referenceSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/** Re-reads chain state for a payment. Only a participant may trigger it. */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.paymentReconcile, subject: user.id }]))) return errors.rateLimited();
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();

  try {
    const deps = paymentDeps();
    const payment = await deps.store.get(reference.data);
    if (!payment || (payment.payer_user_id !== user.id && payment.recipient_user_id !== user.id)) {
      return json({ error: "not_found", message: "Payment not found." }, 404);
    }
    const result = await reconcilePayment(deps, reference.data);
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    return json({ payment: result.payment, verificationUnavailable: result.verificationUnavailable ?? false });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    console.error("payment_reconcile_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
