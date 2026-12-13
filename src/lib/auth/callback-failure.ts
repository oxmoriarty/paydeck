/**
 * Auth callback helpers. Pure, no I/O.
 *
 * The proxy refreshes the session on every request. On /auth/callback that refresh would run before the
 * one time code is exchanged, and a stale cookie from another session on the same device makes it fail with
 * refresh_token_not_found. The code does not need the old session, so the callback path is exempt.
 */
export const AUTH_CALLBACK_PATH = "/auth/callback";

export function isAuthCallbackPath(pathname: string): boolean {
  return pathname === AUTH_CALLBACK_PATH || pathname === `${AUTH_CALLBACK_PATH}/`;
}

/** "browser": the link was opened where the sign up did not start (PKCE code verifier cookie missing). "link": invalid or expired. */
export type CallbackFailure = "browser" | "link";

export function classifyCallbackError(e: unknown): CallbackFailure {
  const name = typeof e === "object" && e !== null ? String((e as { name?: unknown }).name ?? "") : "";
  const message = typeof e === "object" && e !== null ? String((e as { message?: unknown }).message ?? "") : "";
  return name === "AuthPKCECodeVerifierMissingError" || /code verifier/i.test(message) ? "browser" : "link";
}

export const BROWSER_LINK_MESSAGE = "This link was opened in a different browser. Open it on the device where you signed up, or log in.";
export const INVALID_LINK_MESSAGE = "That link is invalid or expired. Log in or request a new one.";
