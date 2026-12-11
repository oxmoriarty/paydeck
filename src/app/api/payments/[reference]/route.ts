import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { after } from "next/server";
import { processDueReconciliations, toView } from "@/lib/payments/service";
import { OPPORTUNISTIC_BATCH_SIZE } from "@/lib/payments/retry-policy";
import { logError } from "@/lib/log";
import { canView } from "@/lib/payments/access";
import { referenceSchema } from "@/lib/payments/schemas";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { currentUser } from "@/server/services/session";

/** Safe status for a participant. Guest payments (no payer account) are readable by their unguessable reference, as a safe projection. */
export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const user = await currentUser();
  if (!user) {
    // Guest status reads are limited by network address, so a payment reference cannot be probed in bulk.
    const ip = hashIp(serverEnv().RATE_LIMIT_SECRET, clientIp(request.headers));
    if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.publicPaymentRead, subject: ip }]))) return errors.rateLimited();
  }
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();
  try {
    const deps = paymentDeps();
    const payment = await deps.store.get(reference.data);
    if (!payment || !canView(payment, user?.id ?? null)) {
      return json({ error: "not_found", message: "Payment not found." }, 404);
    }
    // Backup path: backend activity also drives due retries (bounded, claimed atomically, after the
    // response so the poll stays fast). Only runs while something is actually unresolved.
    if (payment.reconcile_state === "pending" && (payment.payment_status === "submitted" || payment.payment_status === "confirming")) {
      after(async () => {
        try {
          await processDueReconciliations(deps, { limit: OPPORTUNISTIC_BATCH_SIZE, source: "opportunistic" });
        } catch {
          logError("opportunistic_reconcile_failure", {});
        }
      });
    }
    return json({ payment: toView(payment) });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    return errors.server();
  }
}
