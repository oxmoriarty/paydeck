import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { resolveAddressRecipient, resolveRecipient } from "@/lib/payments/targets";
import { resolveRequestSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { directory, targetDeps } from "@/server/invoices";
import { PaymentsNotConfigured, walletForUser } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/**
 * Username or wallet address lookup for payers. Signed in only and rate limited. Unknown, wallet less and own accounts
 * all return the same 404, and no wallet address is ever returned for a username. A pasted address is checked on chain and echoed back in full. The reference expires.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  const allowed = await checkRateLimits(rateLimitStore(), [
    { policy: POLICIES.recipientResolve, subject: user.id },
    { policy: POLICIES.recipientResolveIp, subject: ip },
  ]);
  if (!allowed) return errors.rateLimited();
  const parsed = resolveRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();

  if ("address" in parsed.data) {
    let checked;
    try {
      const payer = await walletForUser(user.id);
      checked = await resolveAddressRecipient(targetDeps(), { userId: user.id, wallet: payer?.wallet ?? null }, parsed.data.address);
    } catch (e) {
      if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Paying an address is not available right now." }, 503);
      throw e;
    }
    if (!checked.ok) return json({ error: checked.error, message: checked.message }, checked.status);
    return json({ recipient: checked.recipient });
  }

  const result = await resolveRecipient(
    { directory, secret: env.RATE_LIMIT_SECRET },
    user.id,
    parsed.data.username,
  );
  if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
  return json({ recipient: result.recipient });
}
