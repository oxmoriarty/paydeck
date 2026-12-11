import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { createGuestInvoiceOrder, INVOICE_UNAVAILABLE } from "@/lib/payments/guest-invoice";
import { guestInvoiceOrderSchema, invoiceReferenceSchema } from "@/lib/payments/schemas";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { targetDeps } from "@/server/invoices";
import { PaymentsNotConfigured } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { logError } from "@/lib/log";

/**
 * Guest invoice order: USDC only, a direct transfer built on the server, no swap provider. The guest
 * wallet is the payer for this one payment. The amount and the merchant wallet come from the invoice
 * (its immutable snapshot) and cannot be chosen here. No account or session is needed or created.
 * Every invoice that cannot be paid, including unknown references, gets the same answer.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  const checks: Parameters<typeof checkRateLimits>[1] = [{ policy: POLICIES.publicInvoiceOrder, subject: ip }];
  if (reference.success) checks.push({ policy: POLICIES.publicInvoiceOrderReference, subject: reference.data });
  if (!(await checkRateLimits(rateLimitStore(), checks))) return errors.rateLimited();
  const body = guestInvoiceOrderSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return errors.badRequest();
  if (!reference.success) {
    const r = INVOICE_UNAVAILABLE();
    return json({ error: r.error, message: r.message }, r.status);
  }

  try {
    const result = await createGuestInvoiceOrder(targetDeps(), {
      invoiceReference: reference.data,
      payerWallet: body.data.payerWallet,
      inputMint: body.data.inputMint,
      idempotencyKey: body.data.idempotencyKey,
    });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    const { ok, ...order } = result;
    void ok;
    return json(order);
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("guest_invoice_order_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
