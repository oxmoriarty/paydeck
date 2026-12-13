import "server-only";
import { errors, json } from "@/lib/api/respond";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { walletKindFor } from "@/server/embedded";
import { passkeyAvailability } from "@/server/passkey";
import { ResetUnavailable, resetRpc } from "@/server/passkey/reset";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { guardWalletChange } from "@/server/wallet-change/guard";

/**
 * Gate for the reset routes: same origin, signed in, verified email, a sign in within 15 minutes (a stolen older session is
 * refused), an embedded wallet, both passkey migrations applied and a per account limit. Hidden (404) when unavailable.
 */
export async function guardPasskeyReset(request: Request, opts: { cancel?: boolean } = {}): Promise<{ userId: string; email: string; ipHash: string } | Response> {
  const g = await guardWalletChange(request, { fresh: true });
  if (g instanceof Response) return g;
  if (!g.user.email) return errors.forbidden();
  // Cancel is not rate limited: it is idempotent, needs a fresh sign in, and a limit keyed by account would let anyone with a session lock the owner out.
  if (!opts.cancel && !(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.passkeyResetUser, subject: g.user.id }]))) return errors.rateLimited();
  if ((await walletKindFor(g.user.id)) !== "embedded") return errors.forbidden();
  try {
    if (!(await passkeyAvailability(g.user.id)).available) return json({ error: "not_found", message: "Not available." }, 404);
    await resetRpc("passkey_reset_pending", { p_user: g.user.id });
  } catch (e) {
    if (e instanceof ResetUnavailable) return json({ error: "not_found", message: "Not available." }, 404);
    return json({ error: "unavailable", message: "The passkey reset is not reachable right now. Try again later." }, 503);
  }
  return { userId: g.user.id, email: g.user.email, ipHash: g.ipHash };
}
