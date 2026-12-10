import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { refundReferenceSchema, verifyRefundSchema } from "@/lib/payments/schemas";
import { submitRefund } from "@/lib/refunds/service";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { PaymentsNotConfigured } from "@/server/payments";
import { refundDeps } from "@/server/refunds";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { logError } from "@/lib/log";

/**
 * Merchant owner only. The signature from the wallet only says where to look. The refund is marked
 * refunded after the backend reads the finalized transaction and the amounts match.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.refundVerify, subject: user.id }]))) return errors.rateLimited();
  const reference = refundReferenceSchema.safeParse((await ctx.params).reference);
  const body = verifyRefundSchema.safeParse(await request.json().catch(() => ({})));
  if (!reference.success || !body.success) return errors.badRequest();

  try {
    const result = await submitRefund(refundDeps(), { reference: reference.data, merchantUserId: user.id, signature: body.data.signature ?? null });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    if (result.refund.status === "confirmed" || result.refund.status === "requires_review" || result.refund.status === "failed") {
      await recordAudit({ type: "refund_state", actorUserId: user.id, metadata: { refund: result.refund.reference, status: result.refund.status } });
    }
    return json({ refund: result.refund, verificationUnavailable: result.verificationUnavailable ?? false });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Refunds are not available yet." }, 503);
    logError("refund_verify_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
