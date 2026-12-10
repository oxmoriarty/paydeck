// Usernames are ASCII only so normalization is a plain lowercase and trim.
// This avoids Unicode lookalike collisions between accounts.
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

const RESERVED = new Set([
  "admin", "administrator", "api", "app", "auth", "billing", "checkout", "help", "invoice", "invoices",
  "login", "logout", "merchant", "pay", "paydeck", "payments", "refund", "root", "settings", "signup",
  "support", "system", "wallet", "www",
]);

export function normalizeUsername(input: string): string {
  return input.trim().toLowerCase();
}

export type UsernameCheck = { ok: true; normalized: string } | { ok: false; reason: "format" | "reserved" };

export function checkUsername(input: string): UsernameCheck {
  const normalized = normalizeUsername(input);
  if (!USERNAME_PATTERN.test(normalized)) return { ok: false, reason: "format" };
  if (RESERVED.has(normalized)) return { ok: false, reason: "reserved" };
  return { ok: true, normalized };
}
