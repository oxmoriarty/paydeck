import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { createPaymentRequest } from "@/lib/invoices/service";
import { toRequestView } from "@/lib/invoices/types";
import { createRequestSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { normalizeUsername } from "@/lib/validation/username";
import { invoiceDeps } from "@/server/invoices";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { onboardingState } from "@/server/services/onboarding";

/** Any account with a verified wallet can request payment. Requests move no funds. */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.requestCreate, subject: user.id }]))) return errors.rateLimited();
  const parsed = createRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();
  const d = parsed.data;
  const payer = d.payerUsername ? normalizeUsername(d.payerUsername.replace(/^@/, "")) : null;
  if (payer === state.username.toLowerCase()) return json({ error: "self_request", message: "You cannot request payment from yourself." }, 422);

  try {
    const result = await createPaymentRequest(
      invoiceDeps(),
      { requesterUserId: user.id, payerUsername: payer, amountMode: d.amountMode, currency: d.currency, tokenMint: d.tokenMint ?? null, amount: d.amount, description: d.description ?? null, expiry: d.expiry },
    );
    if (!result.ok) return json({ error: result.error, message: result.message, reasons: result.reasons }, result.status);
    return json({ request: toRequestView(result.request, Date.now()), pricing: result.pricing, link: `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/app/pay?request=${result.request.reference}` }, 201);
  } catch {
    return errors.server();
  }
}
