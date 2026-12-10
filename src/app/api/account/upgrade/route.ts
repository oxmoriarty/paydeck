import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { upgradeSchema } from "@/lib/payments/schemas";
import { invoiceStore } from "@/server/invoices";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

/** Personal to Merchant on the same account. One database transaction creates the business profile. */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const parsed = upgradeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();
  try {
    const r = await invoiceStore().upgradeToMerchant(user.id, parsed.data.businessName);
    if (r.outcome === "already_merchant") return json({ error: "already_merchant", message: "This account is already a merchant account." }, 409);
    if (r.outcome !== "upgraded") return errors.forbidden();
    return json({ ok: true });
  } catch {
    return errors.server();
  }
}
