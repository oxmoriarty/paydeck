import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { bearerMatches } from "@/lib/security/bearer";
import { sweepDueResets } from "@/lib/passkey/reset";
import { passkeyResetDeps, ResetUnavailable } from "@/server/passkey/reset";
import { sweepDueRecoveries } from "@/server/services/wallet-change";
import { walletChangeDeps } from "@/server/wallet-change";

const authorized = (request: Request) =>
  bearerMatches(request.headers.get("authorization"), [process.env.RECONCILE_SECRET, process.env.CRON_SECRET]);

/**
 * Passkey check resets whose 48 hour wait is over. Before the reset migration is applied this finds nothing and reports 0.
 * An error here never stops the wallet recovery sweep, and it makes the response a 500 so the scheduled job turns red.
 */
async function sweepPasskeyResets(): Promise<{ completed: number; skipped: number; failed: number }> {
  try {
    return await sweepDueResets(passkeyResetDeps(), {});
  } catch (e) {
    if (e instanceof ResetUnavailable) return { completed: 0, skipped: 0, failed: 0 };
    logError("passkey_reset_sweep_failed");
    return { completed: 0, skipped: 0, failed: 1 };
  }
}

/** Scheduled completion of recovery requests past the cooldown, and of passkey check resets. Same secret as the reconcile sweep. */
async function sweep(request: Request) {
  if (!authorized(request)) return errors.forbidden();
  try {
    const result = await sweepDueRecoveries(walletChangeDeps(), {});
    const passkeyReset = await sweepPasskeyResets();
    // Any per request failure returns 500 (with the counts) so the scheduled job turns red. The other
    // requests in the batch were still processed, and failed ones are retried by the next sweep.
    // Passkey reset counts are added only when that sweep had something to report, so an account without resets sees the old shape.
    const extra = passkeyReset.completed + passkeyReset.skipped + passkeyReset.failed > 0 ? { passkeyReset } : {};
    return json({ ...result, ...extra }, result.failed > 0 || passkeyReset.failed > 0 ? 500 : 200);
  } catch {
    logError("wallet_recovery_sweep_failed");
    // The wallet recovery sweep broke. Still try the passkey resets so a delay of one does not hold back the other.
    await sweepPasskeyResets();
    return errors.server();
  }
}
export const POST = sweep;
export const GET = sweep;
