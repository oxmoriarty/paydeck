import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { runReconcileAttempt } from "@/lib/payments/service";
import { referenceSchema } from "@/lib/payments/schemas";
import { clientIp, hashIp } from "@/lib/security/ip";
import { toView } from "@/lib/payments/service";
import { canView } from "@/lib/payments/access";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { logError } from "@/lib/log";

/** Re-reads chain state for a payment. A participant, or anyone holding the reference of a guest payment, may trigger it. */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  const subject = user?.id ?? `ip:${hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers))}`;
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.paymentReconcile, subject }]))) return errors.rateLimited();
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();

  try {
    const deps = paymentDeps();
    const payment = await deps.store.get(reference.data);
    if (!payment || !canView(payment, user?.id ?? null)) {
      return json({ error: "not_found", message: "Payment not found." }, 404);
    }
    // Goes through the same persisted claim and backoff as every other path. If another worker holds
    // the payment or the next attempt is not due yet, the current state is returned unchanged.
    const attempt = await runReconcileAttempt(deps, reference.data, "manual");
    const current = attempt.payment ?? toView(payment);
    return json({ payment: current, verificationUnavailable: attempt.outcome === "rpc_error" });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("payment_reconcile_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
