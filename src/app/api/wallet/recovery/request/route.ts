import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { recoveryRequestSchema } from "@/lib/validation/schemas";
import { walletKindFor } from "@/server/embedded";
import { recordAudit } from "@/server/services/audit";
import { requestRecovery } from "@/server/services/wallet-change";
import { walletChangeDeps } from "@/server/wallet-change";
import { guardWalletChange } from "@/server/wallet-change/guard";

/**
 * Creates a PENDING recovery request. It never changes the wallet. The wallet can change only after the
 * 48 hour cooldown (and, for merchants, an admin approval) through the completion step.
 */
export async function POST(request: Request) {
  const g = await guardWalletChange(request, { fresh: true });
  if (g instanceof Response) return g;
  const parsed = recoveryRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  // The recovery method chosen when the wallet was created (passkey or password) recovers an embedded wallet. The 48 hour
  // Paydeck recovery is for wallets connected from another app only.
  if ((await walletKindFor(g.user.id)) === "embedded") {
    return json({ error: "embedded_wallet", message: "Your Paydeck wallet is recovered with the passkey or password you set when you created it, not through this request." }, 403);
  }
  try {
    const r = await requestRecovery(walletChangeDeps(), {
      userId: g.user.id,
      newAddress: parsed.data.newWalletAddress,
      proof: parsed.data.proof,
      ipHash: g.ipHash,
    });
    if (!r.ok) {
      await recordAudit({ type: "wallet_recovery_failed", actorUserId: g.user.id, ipHash: g.ipHash, metadata: { reason: r.reason } });
      if (r.reason === "already_pending") return json({ error: "already_pending", message: "A recovery request is already pending. Cancel it first." }, 409);
      if (r.reason === "email_not_verified") return json({ error: "email_not_verified", message: "Verify your registered email first." }, 403);
      if (r.reason === "wallet_unavailable" || r.reason === "same_wallet") {
        return json({ error: "wallet_unavailable", message: "This wallet cannot be linked to your account." }, 409);
      }
      return json({ error: "verification_failed", message: "Wallet verification failed. Request a new message and try again." }, 400);
    }
    return json({
      ok: true,
      requestId: r.requestId,
      completesAt: r.completesAt,
      merchantReviewRequired: r.merchantReviewRequired,
      notification: r.notification,
      message:
        r.notification === "sent"
          ? "Recovery requested. A security email was accepted for delivery to your registered email."
          : "Recovery requested. A security email could not be sent because email delivery is not available. Check the pending request in Settings.",
    });
  } catch {
    logError("wallet_recovery_request_failed");
    return errors.server();
  }
}
