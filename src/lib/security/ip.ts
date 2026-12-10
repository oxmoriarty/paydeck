import { isIP } from "node:net";
import { hmacHex } from "./hash";

/**
 * Best effort client address. On Vercel, x-forwarded-for is set by the platform edge.
 * The value is only used for rate limiting and audit hashing, never for authorization.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return headers.get("x-real-ip")?.trim() || "unknown";
}

export function hashIp(secret: string, ip: string): string {
  return hmacHex(secret, `ip:${ip}`).slice(0, 32);
}

/**
 * Client address for security limits that must resist header spoofing.
 * - On Vercel (VERCEL is set) the platform overwrites x-vercel-forwarded-for and x-real-ip, so a
 *   client cannot choose them. x-forwarded-for is never read there because its first hop can be
 *   influenced by the caller on some paths.
 * - Elsewhere, forwarding headers are ignored unless ADMIN_TRUSTED_PROXY_HOPS (n >= 1) says how many
 *   trusted proxies append to x-forwarded-for. The n-th entry from the right is then used, which
 *   proxies add and clients cannot forge. Anything else yields one shared "unknown" bucket, which is
 *   stricter, not looser.
 * The result is only used for rate limiting and hashing, never for authorization.
 */
export function trustedClientIp(headers: Headers, env: Record<string, string | undefined> = process.env): string {
  const valid = (v: string | null | undefined) => {
    const t = v?.trim();
    return t && isIP(t) ? t : null;
  };
  if (env.VERCEL) {
    return valid(headers.get("x-vercel-forwarded-for")?.split(",")[0]) ?? valid(headers.get("x-real-ip")) ?? "unknown";
  }
  const hops = /^\d{1,2}$/.test(env.ADMIN_TRUSTED_PROXY_HOPS ?? "") ? Number(env.ADMIN_TRUSTED_PROXY_HOPS) : 0;
  if (hops >= 1) {
    const parts = (headers.get("x-forwarded-for") ?? "").split(",");
    return valid(parts[parts.length - hops]) ?? "unknown";
  }
  return "unknown";
}
