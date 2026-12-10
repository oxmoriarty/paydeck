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
