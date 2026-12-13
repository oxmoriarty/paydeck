import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { orderRequestSchema } from "@/lib/payments/schemas";
import { createTargetOrder, type OrderTarget } from "@/lib/payments/targets";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { sendAsIsAvailable, verifiedWalletName } from "@/server/account";
import { parseOrderWallet, routingWalletFor } from "@/lib/payments/route-wallet";
import { gateRecipientGets } from "@/lib/payments/recipient-gets-gate";
import { PaymentsNotConfigured, walletForUser } from "@/server/payments";
import { targetDeps } from "@/server/invoices";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { logError } from "@/lib/log";

/**
 * Creates a Jupiter order for a signed in payer. The target is a server issued reference (recipient
 * or invoice). The destination wallet is always resolved here from trusted data.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.paymentOrder, subject: user.id }]))) return errors.rateLimited();

  const parsed = orderRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const d = parsed.data;

  const payer = await walletForUser(user.id);
  if (!payer) return json({ error: "wallet_required", message: "Verify your wallet before paying." }, 403);

  const target: OrderTarget = d.recipientReference
    ? { kind: "recipient", reference: d.recipientReference }
    : d.addressReference
      ? { kind: "address", reference: d.addressReference }
      : { kind: "invoice", reference: d.invoiceReference as string };

  try {
    const gate = await gateRecipientGets(d.recipientGets, () => sendAsIsAvailable(user.id));
    if (!gate.ok) return json({ error: "send_as_is_unavailable", message: "Send as is isn't available right now. Choose Convert to USDC or try again later." }, 409);
    // Routing hint only (D-48, D-49): the wallet the client named, else the wallet app the account was linked with.
    const signingWallet = parseOrderWallet(d.signingWallet) ?? routingWalletFor(null, await verifiedWalletName(user.id));
    const result = await createTargetOrder(targetDeps(), {
      payer: { userId: payer.userId, wallet: payer.wallet },
      target,
      inputMint: d.inputMint,
      inputAmountBaseUnits: d.inputAmountBaseUnits === undefined ? undefined : BigInt(d.inputAmountBaseUnits),
      recipientGets: gate.recipientGets,
      extras: d.references?.length || d.memo ? { references: d.references, memo: d.memo } : undefined,
      signingWallet: signingWallet ?? undefined,
      idempotencyKey: d.idempotencyKey,
    });
    if (!result.ok) return json({ error: result.error, message: result.message, reasons: "reasons" in result ? result.reasons : undefined, detail: "detail" in result ? result.detail : undefined }, result.status);
    return json({
      payment: result.payment,
      replayed: result.replayed,
      transaction: result.transaction,
      requestId: result.requestId,
      quote: result.quote,
      requirement: result.requirement,
      payerWallet: payer.wallet,
    });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured || e instanceof CoinGeckoError) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("payment_order_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
