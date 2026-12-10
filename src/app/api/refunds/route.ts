import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { toBaseUnits } from "@/lib/payments/amount";
import { createRefundSchema } from "@/lib/payments/schemas";
import { createRefund } from "@/lib/refunds/service";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { PaymentsNotConfigured } from "@/server/payments";
import { refundDeps } from "@/server/refunds";
import { recordAudit } from "@/server/services/audit";
import { onboardingState } from "@/server/services/onboarding";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { logError } from "@/lib/log";

/**
 * Merchant owner only. The destination is the verified payer wallet stored on the original payment.
 * The server computes the refundable amount and builds the transaction the merchant wallet signs.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.refundCreate, subject: user.id }]))) return errors.rateLimited();
  const parsed = createRefundSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const state = await onboardingState(user);
  if (state.stage !== "complete" || state.accountType !== "merchant") return errors.forbidden();

  let amount: bigint | "full";
  if (parsed.data.full) amount = "full";
  else {
    const base = toBaseUnits(parsed.data.amount ?? "", 6);
    if (base === null) return json({ error: "invalid_amount", message: "Enter an amount above zero with at most 6 decimal places." }, 400);
    amount = base;
  }

  try {
    const result = await createRefund(refundDeps(), { merchantUserId: user.id, paymentReference: parsed.data.paymentReference, amountBaseUnits: amount });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    await recordAudit({ type: "refund_created", actorUserId: user.id, metadata: { refund: result.refund.reference } });
    return json(
      {
        refund: result.refund,
        transaction: result.transaction,
        signerWallet: result.signerWallet,
        destinationWallet: result.destinationWallet,
        accountCreationLamports: result.accountCreationLamports,
        refundableAfterBaseUnits: result.refundableAfterBaseUnits,
      },
      201,
    );
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Refunds are not available yet." }, 503);
    logError("refund_create_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
