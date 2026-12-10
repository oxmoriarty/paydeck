/**
 * Retry policy for settlement reconciliation. Pure and deterministic: no jitter, no clock, no timers.
 * The schedule is persisted in the database (`payments.next_retry_at`), so it survives restarts.
 */

/** First retry delay in seconds. */
export const BACKOFF_BASE_SECONDS = 30;
/** No delay is longer than this, however many attempts have failed. */
export const BACKOFF_CAP_SECONDS = 3600;
/**
 * After this many unresolved attempts the payment goes to Requires Review. With the 30s doubling
 * schedule capped at 3600s, 36 attempts span about 29 hours, so a long RPC outage does not turn
 * real payments into manual work.
 */
export const MAX_RECONCILE_ATTEMPTS = 36;
/** A claim holds the payment this long. A crashed worker's claim expires on its own. */
export const RECONCILE_LEASE_SECONDS = 60;
/** Upper bound on payments handled by one scheduled sweep. */
export const SWEEP_BATCH_SIZE = 25;
/** Upper bound on extra payments handled opportunistically after a status poll. */
export const OPPORTUNISTIC_BATCH_SIZE = 2;

/** Delay before the attempt that follows failed attempt number `attempt` (1 based): 30, 60, 120 ... capped. */
export function backoffSeconds(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  // Avoid 2 ** large: the cap is reached after 7 doublings.
  if (n > 8) return BACKOFF_CAP_SECONDS;
  return Math.min(BACKOFF_BASE_SECONDS * 2 ** (n - 1), BACKOFF_CAP_SECONDS);
}

/**
 * Why a not yet resolved attempt will be retried. Temporary conditions only. Anything else is either
 * resolved (settled, failed, expired) or permanent (Requires Review).
 */
export type TemporaryReason = "no_signature" | "not_found" | "not_finalized" | "rpc_error";

export type AttemptTrigger = "immediate" | "scheduled" | "opportunistic" | "manual";
