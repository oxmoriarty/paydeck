import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { invoiceStore } from "@/server/invoices";
import { currentUser } from "@/server/services/session";

/** Merchant owner only. A processing invoice (payment submitted) cannot be cancelled. */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();
  try {
    const r = await invoiceStore().cancelInvoice(reference.data, user.id);
    if (r.outcome === "not_found") return json({ error: "not_found", message: "Invoice not found." }, 404);
    if (r.outcome === "in_flight") return json({ error: "in_flight", message: "A payment is being processed for this invoice. It cannot be cancelled now." }, 409);
    if (r.outcome === "not_cancellable") return json({ error: "not_cancellable", message: "This invoice can no longer be cancelled." }, 409);
    return json({ ok: true });
  } catch {
    return errors.server();
  }
}
