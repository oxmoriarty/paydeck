import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { executePayment } from "@/lib/payments/service";
import { executeRequestSchema } from "@/lib/payments/schemas";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { enforceSendCheck } from "@/server/passkey";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { logError } from "@/lib/log";

/** Guest proof is a wallet address sent as `guestWallet`. Only the shape is checked here. The payment decides whether it matches. */
function hasGuestProof(body: unknown): boolean {
  const v = typeof body === "object" && body !== null ? (body as { guestWallet?: unknown }).guestWallet : undefined;
  return typeof v === "string" && v.length > 0;
}

/** Forwards the signed transaction to Jupiter /execute. The response is evidence, never settlement. */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  // Guest invoice payments have no account. They are authorized by the unguessable reference, the order
  // binding and the payer wallet signature, and are rate limited by network address.
  const user = await currentUser();
  const raw = await request.json().catch(() => null);
  // Credentials are checked before any lookup. No session and no guest proof at all is 401 for every
  // reference, so the answer reveals nothing about which payments exist. Credentials that do not match
  // the payment get the uniform 404 from the service.
  if (!user && !hasGuestProof(raw)) return errors.unauthorized();
  const subject = user?.id ?? `ip:${hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers))}`;
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.paymentExecute, subject }]))) return errors.rateLimited();

  const parsed = executeRequestSchema.safeParse(raw);
  if (!parsed.success) return errors.badRequest();

  // Paydeck passkey check: for an account whose embedded wallet has it turned on, a fresh assertion bound to this payment is
  // required before anything is submitted. Guests and every other account are unaffected.
  const { passkey, ...executeInput } = parsed.data;
  if (user) {
    const blocked = await enforceSendCheck(user.id, executeInput.reference, passkey);
    if (blocked) return blocked;
  }

  try {
    const result = await executePayment(paymentDeps(), { userId: user?.id ?? null, ...executeInput });
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    return json({ payment: result.payment });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("payment_execute_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
