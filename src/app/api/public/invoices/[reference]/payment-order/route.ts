import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { createGuestInvoiceOrder, INVOICE_UNAVAILABLE, payable } from "@/lib/payments/guest-invoice";
import { guestInvoiceOrderSchema, invoiceReferenceSchema } from "@/lib/payments/schemas";
import { adminLimitStore } from "@/server/admin/guard";
import { hashIp, trustedClientIp } from "@/lib/security/ip";
import { checkPublicOrderLimits, checkRejectedFlood, publicOrderLimitsFromEnv } from "@/lib/security/public-order-limit";
import { targetDeps } from "@/server/invoices";
import { PaymentsNotConfigured } from "@/server/payments";
import { logError } from "@/lib/log";

function tooMany(retryAfterSeconds: number) {
  const res = errors.rateLimited();
  res.headers.set("Retry-After", String(Math.max(1, Math.ceil(retryAfterSeconds))));
  return res;
}

/**
 * Guest invoice order: USDC only, a direct transfer built on the server, no swap provider. The guest
 * wallet is the payer for this one payment. The amount and the merchant wallet come from the invoice
 * (its immutable snapshot) and cannot be chosen here. No account or session is needed or created.
 * Every invoice that cannot be paid, including unknown references, gets the same answer.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const trusted = trustedClientIp(request.headers);
  // Without a trusted client address all callers would share one bucket, so the per IP bucket is skipped.
  const ip = trusted === "unknown" ? null : hashIp(env.RATE_LIMIT_SECRET, trusted);
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  const body = guestInvoiceOrderSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return errors.badRequest();
  const unavailable = () => {
    const r = INVOICE_UNAVAILABLE();
    return json({ error: r.error, message: r.message }, r.status);
  };
  const store = adminLimitStore();

  try {
    // Cheap pre-checks first: unknown, expired, cancelled and paid invoices are refused here and never
    // count against real payers. They only count against a separate, generous per IP flood bucket.
    const deps = targetDeps();
    const invoice = reference.success ? await deps.invoices.store.getInvoice(reference.data) : null;
    if (!reference.success || !payable(invoice, deps.now ? deps.now() : Date.now())) {
      const flood = await checkRejectedFlood(store, ip);
      return flood.allowed ? unavailable() : tooMany(flood.retryAfterSeconds);
    }
    // Only requests that go on to build a payment (chain RPC) are counted here.
    const verdict = await checkPublicOrderLimits(store, publicOrderLimitsFromEnv(process.env), {
      invoiceReference: reference.data,
      ipHash: ip,
      payerWallet: body.data.payerWallet,
    });
    if (!verdict.allowed) return tooMany(verdict.retryAfterSeconds);
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("guest_invoice_limit_failure", { name: e instanceof Error ? e.name : "unknown" });
    // Fail closed: if the shared limiter or the pre-check read is unavailable, no order is built.
    const res = json({ error: "temporarily_unavailable", message: "Try again shortly." }, 503);
    res.headers.set("Retry-After", "30");
    return res;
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
