import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { toPublicInvoice } from "@/lib/invoices/types";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { invoiceStore } from "@/server/invoices";
import { rateLimitStore } from "@/server/services/rate-limit-store";

/** Guest safe checkout projection. No wallet, no account identity, no internal ids. */
export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.publicInvoice, subject: ip }]))) return errors.rateLimited();
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return json({ error: "not_found", message: "Invoice not found." }, 404);
  const inv = await invoiceStore().getInvoice(reference.data);
  if (!inv || inv.status === "draft") return json({ error: "not_found", message: "Invoice not found." }, 404);
  return json({ invoice: toPublicInvoice(inv, Date.now()) });
}
