import { errors, json } from "@/lib/api/respond";
import { toView } from "@/lib/payments/service";
import { canView } from "@/lib/payments/access";
import { referenceSchema } from "@/lib/payments/schemas";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { currentUser } from "@/server/services/session";

/** Safe status for a participant. Guest payments (no payer account) are readable by their unguessable reference, as a safe projection. */
export async function GET(_request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const user = await currentUser();
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();
  try {
    const payment = await paymentDeps().store.get(reference.data);
    if (!payment || !canView(payment, user?.id ?? null)) {
      return json({ error: "not_found", message: "Payment not found." }, 404);
    }
    return json({ payment: toView(payment) });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    return errors.server();
  }
}
