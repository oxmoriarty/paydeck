import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { createInvoice } from "@/lib/invoices/service";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { createInvoiceSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { invoiceDeps } from "@/server/invoices";
import { onboardingState } from "@/server/services/onboarding";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { logError } from "@/lib/log";

/** Merchant only. The server computes the USDC settlement target and minimum. */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.invoiceCreate, subject: user.id }]))) return errors.rateLimited();
  const parsed = createInvoiceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();

  try {
    const result = await createInvoice(invoiceDeps(), { merchantUserId: user.id, accountType: state.accountType, ...parsed.data });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    const inv = result.invoice;
    return json(
      {
        invoice: {
          reference: inv.reference,
          status: inv.status,
          expiresAt: inv.expires_at,
          amountMinor: inv.amount_minor,
          currency: inv.currency_code,
          settlementTargetUsdcBaseUnits: inv.settlement_target_usdc_base_units,
          minimumSettlementUsdcBaseUnits: inv.minimum_settlement_usdc_base_units,
        },
        // A draft has no public link until it is published.
        link: inv.status === "draft" ? null : `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/i/${inv.reference}`,
      },
      201,
    );
  } catch (e) {
    if (e instanceof CoinGeckoError) return json({ error: "rates_unavailable", message: "Exchange rates are unavailable right now. Try again shortly." }, 503);
    logError("invoice_create_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
