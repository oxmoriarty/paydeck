import { timingSafeEqual } from "node:crypto";
import { errors, json } from "@/lib/api/respond";
import { reconcileStale } from "@/lib/payments/service";
import { reconcileStaleRefunds } from "@/lib/refunds/service";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { refundDeps } from "@/server/refunds";
import { logError } from "@/lib/log";

/** Accepts `Authorization: Bearer <RECONCILE_SECRET>`. Vercel Cron sends `CRON_SECRET` the same way. */
function authorized(request: Request): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return [process.env.RECONCILE_SECRET, process.env.CRON_SECRET].some((secret) => {
    if (!secret || secret.length < 24) return false;
    const expected = Buffer.from(`Bearer ${secret}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

async function sweep(request: Request) {
  if (!authorized(request)) return errors.forbidden();
  try {
    const payments = await reconcileStale(paymentDeps(), { idleSeconds: 30, limit: 25 });
    const refunds = await reconcileStaleRefunds(refundDeps(), { idleSeconds: 30, limit: 25 });
    return json({ payments, refunds });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("reconcile_sweep_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}

/**
 * Sweep for stale in flight payments and refunds (D-08 fallback). There is no built in scheduler: a
 * scheduler must call this (see DEPLOYMENT.md). The route is disabled until a secret of at least 24
 * characters is set. POST is for GitHub Actions or any HTTP caller, GET is for Vercel Cron.
 */
export const POST = sweep;
export const GET = sweep;
