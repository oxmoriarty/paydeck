import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { resetStatus } from "@/lib/passkey/reset";
import { passkeyResetDeps } from "@/server/passkey/reset";
import { guardPasskeyReset } from "@/server/passkey/reset-guard";

/** The owner asks for completion. Nothing happens before the wait is over (the SQL function re-checks it). */
export async function POST(request: Request) {
  const g = await guardPasskeyReset(request);
  if (g instanceof Response) return g;
  try {
    const s = await resetStatus(passkeyResetDeps(), { userId: g.userId });
    if (s.completedNow) return json({ ok: true, completed: true });
    if (s.pending) return json({ error: "wait_not_over", message: "The waiting period is not over yet.", completesAt: s.pending.completesAt }, 409);
    return json({ error: "not_pending", message: "There is no pending reset." }, 409);
  } catch {
    logError("passkey_reset_complete_failed");
    return errors.server();
  }
}
