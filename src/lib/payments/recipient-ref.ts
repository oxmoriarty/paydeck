import { createHmac, timingSafeEqual } from "node:crypto";

const PREFIX = "rcp_";
export const RECIPIENT_REF_TTL_SECONDS = 600;

/**
 * Server issued, stateless recipient reference. It names a recipient account (never a wallet) and
 * expires. The wallet is looked up again from the verified wallet table when an order is created.
 * The key is derived from the server secret with a purpose label so it cannot be confused with other uses.
 */
function key(secret: string): Buffer {
  return createHmac("sha256", secret).update("paydeck:recipient-reference:v1").digest();
}

const sign = (secret: string, body: string) => createHmac("sha256", key(secret)).update(body).digest("base64url");

export function issueRecipientReference(secret: string, userId: string, now: number, ttlSeconds = RECIPIENT_REF_TTL_SECONDS): string {
  const body = Buffer.from(JSON.stringify({ u: userId, e: Math.floor(now / 1000) + ttlSeconds })).toString("base64url");
  return `${PREFIX}${body}.${sign(secret, body)}`;
}

export function verifyRecipientReference(secret: string, ref: string, now: number): { userId: string } | null {
  if (!ref.startsWith(PREFIX) || ref.length > 300) return null;
  const [body, mac, extra] = ref.slice(PREFIX.length).split(".");
  if (!body || !mac || extra !== undefined) return null;
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { u?: unknown; e?: unknown };
    if (typeof parsed.u !== "string" || typeof parsed.e !== "number") return null;
    if (parsed.e * 1000 <= now) return null;
    return { userId: parsed.u };
  } catch {
    return null;
  }
}
