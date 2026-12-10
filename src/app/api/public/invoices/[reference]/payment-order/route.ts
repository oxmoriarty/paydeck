import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { guestInvoiceOrderSchema, invoiceReferenceSchema } from "@/lib/payments/schemas";
import { createTargetOrder } from "@/lib/payments/targets";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { targetDeps } from "@/server/invoices";
import { PaymentsNotConfigured } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { logError } from "@/lib/log";

/**
 * Guest capable invoice order. The guest wallet is the payer identity for this payment only. The
 * merchant wallet comes from the invoice on the server. No account, session or profile is needed.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.publicInvoiceOrder, subject: ip }]))) return errors.rateLimited();
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  const body = guestInvoiceOrderSchema.safeParse(await request.json().catch(() => null));
  if (!reference.success || !body.success) return errors.badRequest();

  try {
    const result = await createTargetOrder(targetDeps(), {
      payer: { userId: null, wallet: body.data.payerWallet },
      target: { kind: "invoice", reference: reference.data },
      inputMint: body.data.inputMint,
      inputAmountBaseUnits: BigInt(body.data.inputAmountBaseUnits),
      idempotencyKey: body.data.idempotencyKey,
    });
    if (!result.ok) return json({ error: result.error, message: result.message, reasons: "reasons" in result ? result.reasons : undefined }, result.status);
    return json({
      payment: result.payment,
      replayed: result.replayed,
      transaction: result.transaction,
      requestId: result.requestId,
      quote: result.quote,
      requirement: result.requirement,
      payerWallet: body.data.payerWallet,
    });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured || e instanceof CoinGeckoError) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("guest_invoice_order_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
