import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { publishInvoice } from "@/lib/invoices/service";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { logError } from "@/lib/log";
import { invoiceDeps } from "@/server/invoices";
import { currentUser } from "@/server/services/session";

/** Merchant owner only. Moves a Draft to Awaiting Payment after validating the required fields. */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const reference = invoiceReferenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();
  try {
    const result = await publishInvoice(invoiceDeps(), { merchantUserId: user.id, reference: reference.data });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    const inv = result.invoice;
    return json({
      invoice: {
        reference: inv.reference,
        status: inv.status,
        expiresAt: inv.expires_at,
        amountMinor: inv.amount_minor,
        currency: inv.currency_code,
        settlementTargetUsdcBaseUnits: inv.settlement_target_usdc_base_units,
        minimumSettlementUsdcBaseUnits: inv.minimum_settlement_usdc_base_units,
      },
      link: `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/i/${inv.reference}`,
    });
  } catch (e) {
    if (e instanceof CoinGeckoError) return json({ error: "rates_unavailable", message: "Exchange rates are unavailable right now. Try again shortly." }, 503);
    logError("invoice_publish_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
