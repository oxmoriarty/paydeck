/** Framework-free handling of a failed /api/payments/execute response. */
export const SESSION_ENDED_MESSAGE = "Your session ended. Sign in again to continue. Nothing was charged.";

export interface ExecuteFailureInput {
  status?: number;
  data: { error?: unknown; message?: unknown };
}

/**
 * A 401 means the session ended before the payment was submitted. The old order is never reused and
 * nothing is resubmitted automatically: after signing in the payer starts again with fresh data and a new quote.
 */
export function executeFailure(res: ExecuteFailureInput, fallback: string): { sessionEnded: boolean; message: string } {
  if (res.status === 401 || res.data.error === "unauthorized") return { sessionEnded: true, message: SESSION_ENDED_MESSAGE };
  return { sessionEnded: false, message: typeof res.data.message === "string" && res.data.message ? res.data.message : fallback };
}
