import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { resolveRecipient } from "@/lib/payments/targets";
import { resolveRequestSchema } from "@/lib/payments/schemas";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { directory } from "@/server/invoices";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/**
 * Username lookup for payers. Signed in only and rate limited. Unknown, wallet less and own accounts
 * all return the same 404, and no wallet address is ever returned. The reference expires.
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

  const result = await resolveRecipient(
    { directory, secret: env.RATE_LIMIT_SECRET },
    user.id,
    parsed.data.username,
  );
  if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
  return json({ recipient: result.recipient });
}
