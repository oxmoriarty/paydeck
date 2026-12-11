/**
 * Redirect validation for the wallet deeplink flow. Pure: the page origin and environment are passed in.
 * The wallet appends its response to redirect_link, so a wrong redirect would leak the encrypted response
 * to another origin, and an open redirect would let a crafted link send users elsewhere after the flow.
 */

/** The only route wallets are redirected to. */
export const RETURN_ROUTE = "/wallet/return";
/** Query parameter holding the opaque, single use flow id. */
export const FLOW_PARAM = "pd_flow";

const FLOW_ID_RE = /^[1-9A-HJ-NP-Za-km-z]{16,32}$/;

export function isValidFlowId(id: unknown): id is string {
  return typeof id === "string" && FLOW_ID_RE.test(id);
}

/** True for same-site relative paths such as /app/pay/1. Rejects //host, /\host, control characters and absolute URLs. */
export function isSafeRelativePath(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0 || path.length > 512) return false;
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return false;
  return true;
}

/** Builds redirect_link: `<origin>/wallet/return?pd_flow=<id>`. Throws on an invalid origin or flow id. */
export function buildRedirectLink(pageOrigin: string, flowId: string, nodeEnv: string | undefined = process.env.NODE_ENV): string {
  if (!isValidFlowId(flowId)) throw new Error("Invalid flow id");
  const link = `${pageOrigin}${RETURN_ROUTE}?${FLOW_PARAM}=${encodeURIComponent(flowId)}`;
  const result = validateRedirectLink(link, pageOrigin, nodeEnv);
  if (!result.ok) throw new Error(result.reason);
  return link;
}

export type RedirectCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * redirect_link must be https (http://localhost only outside production), have exactly the page origin,
 * point at the fixed return route and carry no credentials or fragment.
 */
export function validateRedirectLink(link: string, pageOrigin: string, nodeEnv: string | undefined = process.env.NODE_ENV): RedirectCheck {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return { ok: false, reason: "Redirect link is not a valid URL" };
  }
  const isLocalDev = url.protocol === "http:" && url.hostname === "localhost" && nodeEnv !== "production";
  if (url.protocol !== "https:" && !isLocalDev) return { ok: false, reason: "Redirect link must use https" };
  if (url.origin !== pageOrigin) return { ok: false, reason: "Redirect link origin does not match this site" };
  if (url.username || url.password || url.hash) return { ok: false, reason: "Redirect link must not contain credentials or a fragment" };
  if (url.pathname !== RETURN_ROUTE) return { ok: false, reason: "Redirect link must point at the wallet return route" };
  return { ok: true, url };
}
