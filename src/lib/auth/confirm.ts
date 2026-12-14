import { parseReturnTo, signupUrlFor } from "@/lib/auth/return-to";

/** Pure helpers for /auth/confirm. No I/O. */
export const AUTH_CONFIRM_PATH = "/auth/confirm";

export function isAuthConfirmPath(pathname: string): boolean {
  return pathname === AUTH_CONFIRM_PATH || pathname === `${AUTH_CONFIRM_PATH}/`;
}

export const CONFIRM_TYPES = ["recovery", "signup", "email", "email_change", "invite", "magiclink"] as const;
export type ConfirmType = (typeof CONFIRM_TYPES)[number];

const TOKEN_HASH = /^[A-Za-z0-9_.-]{16,256}$/;
const CODE = /^[A-Za-z0-9_-]{8,256}$/;

export type ConfirmParams =
  | { kind: "otp"; tokenHash: string; type: ConfirmType }
  | { kind: "code"; code: string }
  | { kind: "invalid" };

export function parseConfirmParams(q: URLSearchParams): ConfirmParams {
  const tokenHash = q.get("token_hash");
  const type = q.get("type");
  if (tokenHash !== null || type !== null) {
    if (tokenHash && TOKEN_HASH.test(tokenHash) && type && (CONFIRM_TYPES as readonly string[]).includes(type)) {
      return { kind: "otp", tokenHash, type: type as ConfirmType };
    }
    return { kind: "invalid" };
  }
  const code = q.get("code");
  return code && CODE.test(code) ? { kind: "code", code } : { kind: "invalid" };
}

/** Internal path only. Password recovery always goes to the fixed update page; the rest continue through /signup. */
export function confirmDestination(type: ConfirmType | "code", next: string | null): string {
  if (type === "recovery") return "/reset-password/update";
  if (next === "/reset-password/update") return next;
  const dest = parseReturnTo(next);
  return dest ? signupUrlFor(dest) : "/signup";
}

/** Email confirmation links. They verify the address only and never sign this browser in. */
export function isVerifyOnlyType(type: ConfirmType): boolean {
  return type === "signup" || type === "email";
}

export const VERIFIED_PATH = "/auth/verified";
