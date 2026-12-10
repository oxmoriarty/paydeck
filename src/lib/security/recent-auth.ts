/**
 * Step-up for actions that redirect settlement (wallet replacement). The signed-in session must come from a
 * sign-in within the last 15 minutes, so a session cookie that was stolen or left open cannot replace the
 * wallet on its own. Fails closed: a missing or unparsable timestamp is not recent.
 */
export const RECENT_SIGN_IN_SECONDS = 15 * 60;

export function isRecentSignIn(lastSignInAt: string | null | undefined, nowMs: number, maxAgeSeconds = RECENT_SIGN_IN_SECONDS): boolean {
  if (!lastSignInAt) return false;
  const t = Date.parse(lastSignInAt);
  if (!Number.isFinite(t)) return false;
  const age = nowMs - t;
  // A timestamp in the future (clock skew beyond one minute) is not trusted.
  return age >= -60_000 && age <= maxAgeSeconds * 1000;
}

export const REAUTH_REQUIRED = {
  error: "reauth_required",
  message: "For your security, sign in again before replacing your wallet. Then retry.",
} as const;
