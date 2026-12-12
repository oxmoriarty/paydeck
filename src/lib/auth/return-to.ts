/**
 * The single place that decides where a person lands after login or signup. A return destination is
 * only ever an internal path that matches the allowlist below. Everything else (absolute URLs,
 * protocol relative URLs, backslashes, encoded separators, control characters, unknown routes,
 * unknown query keys) collapses to the fallback. Pure functions, no I/O, safe in the proxy, the
 * server and the browser.
 *
 * Nothing sensitive is carried in the destination. Only references and usernames that are already
 * in the page URL, and a short list of plain query keys, survive.
 */

export const DEFAULT_RETURN = "/app";
const MAX_LENGTH = 512;
const ORIGIN = "https://return-to.invalid";

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const INVOICE_REF = /^inv_[A-Za-z0-9_-]{20,40}$/;
const PAYMENT_REF = /^pay_[A-Za-z0-9_-]{20,40}$/;
const USERNAME = /^[a-z0-9_]{3,20}$/;
/** Query values stay short and plain. Anything that could smuggle a URL or a secret is dropped with the key. */
const QUERY_VALUE = /^[A-Za-z0-9_.-]{1,64}$/;

/** Query keys that survive, per exact pathname. Any other key is removed. */
const QUERY_ALLOWLIST: Record<string, readonly string[]> = {
  "/app/pay": ["to"],
};

function pathAllowed(pathname: string): boolean {
  if (pathname === "/app") return true;
  const parts = pathname.split("/").slice(1);
  if (parts[0] === "app") return parts.length <= 5 && parts.slice(1).every((s) => SEGMENT.test(s));
  if (parts.length !== 2) return false;
  if (parts[0] === "i") return INVOICE_REF.test(parts[1]);
  if (parts[0] === "u") return USERNAME.test(parts[1]);
  if (parts[0] === "receipt") return PAYMENT_REF.test(parts[1]);
  return false;
}

/** Returns a normalized internal destination, or null when the input is not an allowed destination. */
export function parseReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(raw)) return null;
  if (raw.includes("#")) return null;
  const queryAt = raw.indexOf("?");
  const rawPath = queryAt === -1 ? raw : raw.slice(0, queryAt);
  // No percent escapes in the path: references and usernames never need them, and they hide separators.
  if (rawPath.includes("%")) return null;

  let url: URL;
  try {
    url = new URL(raw, ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== ORIGIN || url.username || url.password) return null;
  if (url.pathname !== rawPath || !pathAllowed(url.pathname)) return null;

  const allowed = QUERY_ALLOWLIST[url.pathname] ?? [];
  const kept = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (allowed.includes(key) && !kept.has(key) && QUERY_VALUE.test(value)) kept.set(key, value);
  }
  const query = kept.toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

/** Normalized destination, or the fallback. */
export function safeReturnTo(raw: unknown, fallback: string = DEFAULT_RETURN): string {
  return parseReturnTo(raw) ?? fallback;
}

/** Pages the proxy sends signed out visitors away from. Other paths are public. */
export function isProtectedPath(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

/** Login URL that returns to the given destination. Falls back to a bare login URL when the destination is not allowed. */
export function loginUrlFor(pathname: string, search: string): string {
  const dest = parseReturnTo(`${pathname}${search}`);
  return dest ? `/login?next=${encodeURIComponent(dest)}` : "/login";
}

/** Same as loginUrlFor, for the sign up page. */
export function signupUrlFor(destination: string): string {
  const dest = parseReturnTo(destination);
  return dest ? `/signup?next=${encodeURIComponent(dest)}` : "/signup";
}

/**
 * Where the login page sends a visitor before showing the form. A signed in visitor continues to the
 * validated destination (anything not allowed collapses to the default). A signed out visitor, or one who
 * arrived with a failed sign in link, stays on the form (null).
 */
export function loginRedirectFor(signedIn: boolean, next: unknown, linkError = false): string | null {
  return signedIn && !linkError ? safeReturnTo(next) : null;
}
