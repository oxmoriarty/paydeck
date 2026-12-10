import { errors, json } from "@/lib/api/respond";
import { toView } from "@/lib/payments/service";
import { referenceSchema } from "@/lib/payments/schemas";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { currentUser } from "@/server/services/session";

/** Safe status for a participant. Guest lookup by reference arrives with guest checkout (Phase 4). */
export async function GET(_request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();
  try {
    const payment = await paymentDeps().store.get(reference.data);
    if (!payment || (payment.payer_user_id !== user.id && payment.recipient_user_id !== user.id)) {
      return json({ error: "not_found", message: "Payment not found." }, 404);
    }
    return json({ payment: toView(payment) });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    return errors.server();
  }
}
