import { createHash, timingSafeEqual } from "node:crypto";

const MIN_SECRET_LENGTH = 24;
const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * True when `Authorization: Bearer <secret>` matches one of the configured secrets. Both sides are
 * hashed first so the comparison is constant time regardless of length. Unset or short secrets
 * never match, which disables the endpoint until a strong secret is configured. Every secret is
 * compared, with no early exit.
 */
export function bearerMatches(header: string | null, secrets: (string | undefined)[]): boolean {
  const given = digest(header ?? "");
  let ok = false;
  for (const secret of secrets) {
    const usable = !!secret && secret.length >= MIN_SECRET_LENGTH;
    const expected = digest(usable ? `Bearer ${secret}` : "");
    if (timingSafeEqual(given, expected) && usable) ok = true;
  }
  return ok;
}
