import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { logError } from "@/lib/log";
import { refundReferenceSchema, submitSignedRefundSchema } from "@/lib/payments/schemas";
import { submitSignedRefund } from "@/lib/refunds/service";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { walletKindFor } from "@/server/embedded";
import { enforceSendCheck } from "@/server/passkey";
import { PaymentsNotConfigured } from "@/server/payments";
import { refundDeps } from "@/server/refunds";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/**
 * Merchant owner with an embedded (Paydeck) wallet only. An embedded wallet signs without sending, so the signed refund
 * transaction comes here and Paydeck's server submits it. The signed message must equal the one the server built for this
 * refund, so the destination, amount and signer cannot be changed by the client. External wallets keep sending their own.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.refundVerify, subject: user.id }]))) return errors.rateLimited();
  const reference = refundReferenceSchema.safeParse((await ctx.params).reference);
  const body = submitSignedRefundSchema.safeParse(await request.json().catch(() => null));
  if (!reference.success || !body.success) return errors.badRequest();
  if ((await walletKindFor(user.id)) !== "embedded") return errors.forbidden();

  // Paydeck passkey check, bound to this refund reference.
  const blocked = await enforceSendCheck(user.id, reference.data, body.data.passkey);
  if (blocked) return blocked;

  try {
    const result = await submitSignedRefund(refundDeps(), {
      reference: reference.data,
      merchantUserId: user.id,
      signedTransactionBase64: body.data.signedTransaction,
    });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    if (result.refund.status === "confirmed" || result.refund.status === "requires_review" || result.refund.status === "failed") {
      await recordAudit({ type: "refund_state", actorUserId: user.id, metadata: { refund: result.refund.reference, status: result.refund.status } });
    }
    return json({ refund: result.refund, verificationUnavailable: result.verificationUnavailable ?? false });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Refunds are not available yet." }, 503);
    logError("refund_submit_signed_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
