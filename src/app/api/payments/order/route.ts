import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { createOrder } from "@/lib/payments/service";
import { orderRequestSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { paymentDeps, PaymentsNotConfigured, resolveRecipient, walletForUser } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/** Creates a Jupiter order. The recipient wallet is resolved here from the verified wallet table. */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.paymentOrder, subject: user.id }]))) return errors.rateLimited();

  const parsed = orderRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();

  const payer = await walletForUser(user.id);
  if (!payer) return json({ error: "wallet_required", message: "Verify your wallet before paying." }, 403);
  const recipient = await resolveRecipient(parsed.data.recipientUsername);
  if (!recipient) return json({ error: "recipient_unavailable", message: "That recipient cannot receive payments." }, 404);

  try {
    const result = await createOrder(paymentDeps(), {
      payer: { userId: payer.userId, wallet: payer.wallet },
      recipient: { userId: recipient.userId, wallet: recipient.wallet },
      inputMint: parsed.data.inputMint,
      inputAmountBaseUnits: BigInt(parsed.data.inputAmountBaseUnits),
      idempotencyKey: parsed.data.idempotencyKey,
    });
    if (!result.ok) return json({ error: result.error, message: result.message, reasons: result.reasons }, result.status);
    return json({
      payment: result.payment,
      replayed: result.replayed,
      transaction: result.transaction,
      requestId: result.requestId,
      quote: result.quote,
      payerWallet: payer.wallet,
    });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    console.error("payment_order_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
