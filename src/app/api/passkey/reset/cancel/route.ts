import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { cancelReset } from "@/lib/passkey/reset";
import { resetRpc } from "@/server/passkey/reset";
import { guardPasskeyReset } from "@/server/passkey/reset-guard";

/** Cancels the pending reset at any time during the wait. The check was never off. */
export async function POST(request: Request) {
  const g = await guardPasskeyReset(request, { cancel: true });
  if (g instanceof Response) return g;
  try {
    const cancelled = await cancelReset(resetRpc, { userId: g.userId, ipHash: g.ipHash });
    if (!cancelled) return json({ error: "not_pending", message: "There is no pending reset." }, 409);
    return json({ ok: true });
  } catch {
    logError("passkey_reset_cancel_failed");
    return errors.server();
  }
}
