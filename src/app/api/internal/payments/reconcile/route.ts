import { timingSafeEqual } from "node:crypto";
import { errors, json } from "@/lib/api/respond";
import { reconcileStale } from "@/lib/payments/service";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";

function authorized(request: Request): boolean {
  const secret = process.env.RECONCILE_SECRET;
  if (!secret || secret.length < 24) return false;
  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Sweep for stale in flight payments. There is no built in scheduler: an operator must call this
 * from a scheduler (see HANDOFF.md). The route is disabled when RECONCILE_SECRET is unset.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return errors.forbidden();
  try {
    const result = await reconcileStale(paymentDeps(), { idleSeconds: 30, limit: 25 });
    return json(result);
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    return errors.server();
  }
}
