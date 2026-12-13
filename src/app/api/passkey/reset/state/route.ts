import { errors, json } from "@/lib/api/respond";
import { resetStatus } from "@/lib/passkey/reset";
import { walletKindFor } from "@/server/embedded";
import { passkeyAvailability } from "@/server/passkey";
import { passkeyResetDeps } from "@/server/passkey/reset";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/**
 * Settings state of the reset. A reset whose wait is over is completed here first (atomically), so the owner does not depend on
 * the daily job. Hidden (`available: false`) before the migration is applied or on any read problem.
 */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if ((await walletKindFor(user.id)) !== "embedded") return json({ available: false });
  try {
    if (!(await passkeyAvailability(user.id)).available) return json({ available: false });
    const s = await resetStatus(passkeyResetDeps(), { userId: user.id });
    return json({ available: true, completed: s.completedNow, pending: s.pending ? { completesAt: s.pending.completesAt, requestedAt: s.pending.requestedAt } : null });
  } catch {
    // ResetUnavailable (migration not applied) or any read problem: the feature is simply not shown.
    return json({ available: false });
  }
}
