import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { requestReset } from "@/lib/passkey/reset";
import { passkeyResetDeps } from "@/server/passkey/reset";
import { guardPasskeyReset } from "@/server/passkey/reset-guard";
import { recordAudit } from "@/server/services/audit";

/**
 * Creates a PENDING reset. Needs a fresh sign in AND the emailed code. The check stays on and enforced for the whole wait.
 * It turns off only through the completion step after 48 hours.
 */
export async function POST(request: Request) {
  const g = await guardPasskeyReset(request);
  if (g instanceof Response) return g;
  try {
    const r = await requestReset(passkeyResetDeps(), { userId: g.userId, ipHash: g.ipHash });
    if (!r.ok) {
      await recordAudit({ type: "passkey_reset_failed", actorUserId: g.userId, ipHash: g.ipHash, metadata: { reason: r.reason } });
      if (r.reason === "already_pending") return json({ error: "already_pending", message: "A reset is already pending. Cancel it first." }, 409);
      if (r.reason === "not_enabled") return json({ error: "not_enabled", message: "The passkey check is not on." }, 409);
      return json({ error: "email_not_verified", message: "Verify your registered email first." }, 403);
    }
    return json({
      ok: true,
      requestId: r.requestId,
      completesAt: r.completesAt,
      notification: r.notification,
      message:
        r.notification === "sent"
          ? "Reset requested. The check stays on until the waiting period is over. A security email was accepted for delivery to your registered email."
          : "Reset requested. The check stays on until the waiting period is over. A security email could not be sent because email delivery is not available. Check the pending reset in Settings.",
    });
  } catch {
    logError("passkey_reset_request_failed");
    return errors.server();
  }
}
