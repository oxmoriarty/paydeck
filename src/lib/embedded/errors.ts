/**
 * Maps errors from the Openfort SDK to text for the person. Pure: no Openfort import, so it is testable and cheap to bundle.
 *
 * Openfort's free plan allows 2,000 operations a month and stops at a hard 402. Rate limits answer 429. For both, the
 * person sees one clear message and Paydeck never retries on its own and never falls back to another signer.
 */
export const SIGNING_UNAVAILABLE_MESSAGE = "Paydeck wallet signing is unavailable right now. Try again later.";
export const PASSKEY_CANCELLED_MESSAGE = "The passkey was not confirmed. Nothing was signed.";
export const PASSKEY_UNSUPPORTED_CODE = "passkey_prf_not_supported";

export type EmbeddedErrorKind = "quota" | "passkey_unsupported" | "passkey_cancelled" | "unknown";

type Loose = { status?: unknown; statusCode?: unknown; error?: unknown; code?: unknown; name?: unknown; message?: unknown; shortMessage?: unknown; details?: unknown; cause?: unknown };

/** The error and its causes, innermost last. Bounded so a cyclic cause cannot loop. */
function chain(e: unknown): Loose[] {
  const out: Loose[] = [];
  let cur: unknown = e;
  for (let i = 0; i < 6 && cur && typeof cur === "object"; i++) {
    out.push(cur as Loose);
    cur = (cur as Loose).cause;
  }
  return out;
}

const text = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

export function classifyEmbeddedError(e: unknown): EmbeddedErrorKind {
  const links = chain(e);
  for (const l of links) {
    const status = Number(l.status ?? l.statusCode);
    if (status === 402 || status === 429) return "quota";
  }
  for (const l of links) {
    const haystack = [l.name, l.message, l.shortMessage, l.details, l.error, l.code].map(text).join(" ");
    if (/\b(402|429)\b/.test(haystack) || /payment required|too many requests|rate limit|quota|usage limit/.test(haystack)) return "quota";
    if (haystack.includes(PASSKEY_UNSUPPORTED_CODE) || haystack.includes("passkeyprfnotsupported") || /\bprf\b.*not supported|not supported.*\bprf\b/.test(haystack)) return "passkey_unsupported";
    if (haystack.includes("passkey_user_cancelled") || haystack.includes("passkeyusercancelled") || haystack.includes("notallowederror")) return "passkey_cancelled";
  }
  return "unknown";
}

/** Text for the person. Unknown errors keep their own short message when it is short and plain, else the fallback. */
export function embeddedErrorMessage(e: unknown, fallback: string): string {
  switch (classifyEmbeddedError(e)) {
    case "quota":
      return SIGNING_UNAVAILABLE_MESSAGE;
    case "passkey_cancelled":
      return PASSKEY_CANCELLED_MESSAGE;
    default: {
      const m = (e as Loose | null)?.shortMessage ?? (e as Loose | null)?.message;
      return typeof m === "string" && m.length > 0 && m.length <= 140 ? m : fallback;
    }
  }
}

/** Thrown by Paydeck code, not by Openfort, so callers can tell a quota stop from an ordinary failure. */
export class EmbeddedQuotaError extends Error {
  constructor() {
    super(SIGNING_UNAVAILABLE_MESSAGE);
    this.name = "EmbeddedQuotaError";
  }
}
