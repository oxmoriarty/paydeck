import { errors, json } from "@/lib/api/respond";
import { processDueReconciliations } from "@/lib/payments/service";
import { SWEEP_BATCH_SIZE } from "@/lib/payments/retry-policy";
import { bearerMatches } from "@/lib/security/bearer";
import { reconcileStaleRefunds } from "@/lib/refunds/service";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { refundDeps } from "@/server/refunds";
import { logError } from "@/lib/log";

/** Accepts `Authorization: Bearer <RECONCILE_SECRET>`. Vercel Cron sends `CRON_SECRET` the same way. */
const authorized = (request: Request) =>
  bearerMatches(request.headers.get("authorization"), [process.env.RECONCILE_SECRET, process.env.CRON_SECRET]);

async function sweep(request: Request) {
  if (!authorized(request)) return errors.forbidden();
  try {
    const payments = await processDueReconciliations(paymentDeps(), { limit: SWEEP_BATCH_SIZE, source: "scheduled" });
    const refunds = await reconcileStaleRefunds(refundDeps(), { idleSeconds: 30, limit: SWEEP_BATCH_SIZE });
    return json({ payments, refunds });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("reconcile_sweep_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}

/**
 * Scheduled backup (D-08). Immediate verification after execute is the primary path. This processes
 * only payments whose persisted `next_retry_at` is due, in a bounded batch, through an atomic claim
 * in SQL, so duplicate or overlapping scheduler runs cannot settle a payment twice. The request has
 * no body and any client supplied status is ignored by design. The route is disabled until a secret
 * of at least 24 characters is set. POST is for GitHub Actions or any HTTP caller, GET is for Vercel
 * Cron (daily on Hobby, see DEPLOYMENT.md).
 */
export const POST = sweep;
export const GET = sweep;
