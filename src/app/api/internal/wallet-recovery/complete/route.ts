import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { bearerMatches } from "@/lib/security/bearer";
import { sweepDueRecoveries } from "@/server/services/wallet-change";
import { walletChangeDeps } from "@/server/wallet-change";

const authorized = (request: Request) =>
  bearerMatches(request.headers.get("authorization"), [process.env.RECONCILE_SECRET, process.env.CRON_SECRET]);

/** Scheduled completion of recovery requests past the cooldown. Same secret as the reconcile sweep. */
async function sweep(request: Request) {
  if (!authorized(request)) return errors.forbidden();
  try {
    const result = await sweepDueRecoveries(walletChangeDeps(), {});
    // Any per request failure returns 500 (with the counts) so the scheduled job turns red. The other
    // requests in the batch were still processed, and failed ones are retried by the next sweep.
    return json(result, result.failed > 0 ? 500 : 200);
  } catch {
    logError("wallet_recovery_sweep_failed");
    return errors.server();
  }
}
export const POST = sweep;
export const GET = sweep;
