import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { INVOICE_UNAVAILABLE } from "@/lib/payments/guest-invoice";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { toPublicInvoice } from "@/lib/invoices/types";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { invoiceStore } from "@/server/invoices";
import { rateLimitStore } from "@/server/services/rate-limit-store";

/**
 * Guest safe checkout projection of a payable invoice. No wallet, no account identity, no internal ids.
 * Unknown, draft, expired, cancelled, paid, underpaid and processing invoices all answer identically, so
 * the endpoint cannot be used to learn which references exist or what happened to them.
 */
export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.publicInvoice, subject: ip }]))) return errors.rateLimited();
  const unavailable = () => {
    const r = INVOICE_UNAVAILABLE();
    return json({ error: r.error, message: r.message }, r.status);
  };
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return unavailable();
  const inv = await invoiceStore().getInvoice(reference.data);
  if (!inv) return unavailable();
  const view = toPublicInvoice(inv, Date.now());
  if (!view.payable) return unavailable();
  return json({ invoice: view });
}
