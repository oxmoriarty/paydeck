import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { decideReview, decisionSchema } from "@/lib/admin/review";
import { logError } from "@/lib/log";
import { referenceSchema } from "@/lib/payments/schemas";
import { adminReviewStore } from "@/server/admin";
import { guardAdminRoute } from "@/server/admin/guard";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";

/**
 * Records a review outcome. Verified successful and Verified failed re-run the shared independent
 * verification, so this route can never mark a payment Paid by itself.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const guard = await guardAdminRoute(request, ["modify"]);
  if ("response" in guard) return guard.response;
  const admin = guard.admin;
  if (!sameOrigin(request, serverEnv().NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  const input = decisionSchema.safeParse(await request.json().catch(() => null));
  if (!reference.success || !input.success) return errors.badRequest();
  try {
    const r = await decideReview(adminReviewStore(), paymentDeps(), admin.id, reference.data, input.data);
    if (!r.ok) return json({ error: r.error, message: r.message }, r.status);
    return json({ ok: true, resultingStatus: r.resulting, verification: r.verification ?? null, decisionId: r.decisionId });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("admin_review_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
