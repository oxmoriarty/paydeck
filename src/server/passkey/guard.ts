import "server-only";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import type { PasskeyDeps } from "@/lib/passkey/service";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { walletKindFor } from "@/server/embedded";
import { passkeyAvailability, passkeyDeps } from "@/server/passkey";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

/**
 * Common checks for the passkey routes: same origin, a signed in account with an embedded wallet, the migration applied,
 * a usable app URL and a per account limit. Returns the account id and the deps, or the response to send.
 */
export async function guardPasskey(request: Request): Promise<{ userId: string; deps: PasskeyDeps } | Response> {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.passkeyAttempt, subject: user.id }]))) return errors.rateLimited();
  if ((await walletKindFor(user.id)) !== "embedded") return errors.forbidden();
  const deps = passkeyDeps();
  let available = false;
  try {
    available = deps !== null && (await passkeyAvailability(user.id)).available;
  } catch {
    return json({ error: "unavailable", message: "The passkey check is not reachable right now. Try again later." }, 503);
  }
  if (!deps || !available) return json({ error: "not_found", message: "Not available." }, 404);
  return { userId: user.id, deps };
}
