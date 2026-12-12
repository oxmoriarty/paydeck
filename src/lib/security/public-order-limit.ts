/**
 * Rate limits for the public (no login) invoice payment-order endpoint. Pure logic.
 * Buckets, all in the shared Postgres store (see admin-rate-limit.ts, consume_rate_limit_window):
 * - per caller: one bucket per trusted IP hash. There is deliberately no per wallet bucket: a wallet address is public
 *   and unauthenticated, so a bucket keyed on it would let a third party lock a payer out.
 * - per invoice: a higher backstop so one invoice link cannot be used to hammer the providers
 * Only requests that pass the cheap pre-checks (known, open, unexpired invoice, valid body) are counted
 * here, so rejected requests never use up a real payer's allowance. Fixed windows: a burst across a
 * window edge can reach up to twice the limit.
 */
import { parseAdminLimit, type AdminLimitResult, type AdminLimitStore } from "./admin-rate-limit";

export const PUBLIC_ORDER_WINDOW_SECONDS = 60;
export const PUBLIC_ORDER_DEFAULTS = { perCaller: 10, perInvoice: 120 } as const;
export const PUBLIC_ORDER_ENV = {
  perCaller: "PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN",
  perInvoice: "PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN",
} as const;
/** Flood guard for requests the pre-checks reject (unknown, expired, cancelled, paid). Separate from the payer buckets. */
export const PUBLIC_ORDER_REJECTED_PER_IP = 60;

export type PublicOrderLimits = { perCaller: number; perInvoice: number };

/** Integers 1 to 10000. Anything else falls back to the default, never to unlimited. */
export function publicOrderLimitsFromEnv(env: Record<string, string | undefined>): PublicOrderLimits {
  return {
    perCaller: parseAdminLimit(env[PUBLIC_ORDER_ENV.perCaller], PUBLIC_ORDER_DEFAULTS.perCaller),
    perInvoice: parseAdminLimit(env[PUBLIC_ORDER_ENV.perInvoice], PUBLIC_ORDER_DEFAULTS.perInvoice),
  };
}

const allow: AdminLimitResult = { allowed: true, retryAfterSeconds: 0 };

/**
 * The caller bucket is charged first. The invoice backstop is charged only when the caller is allowed, so a
 * caller already over its own limit cannot use up the allowance of real payers. `ipHash` is null when no
 * trusted client address is known: the per IP bucket is then skipped (unrelated payers must not throttle each
 * other) and only the invoice backstop applies. Production should configure ADMIN_TRUSTED_PROXY_HOPS.
 */
export async function checkPublicOrderLimits(
  store: AdminLimitStore,
  limits: PublicOrderLimits,
  input: { invoiceReference: string; ipHash: string | null },
): Promise<AdminLimitResult> {
  if (input.ipHash) {
    const caller = await store.consume(`public-order:ip:${input.ipHash}`, PUBLIC_ORDER_WINDOW_SECONDS, limits.perCaller);
    if (!caller.allowed) return caller;
  }
  return store.consume(`public-order:invoice:${input.invoiceReference}`, PUBLIC_ORDER_WINDOW_SECONDS, limits.perInvoice);
}

/** Generous per IP bucket for requests the pre-checks rejected. Never touches the payer buckets. */
export async function checkRejectedFlood(store: AdminLimitStore, ipHash: string | null): Promise<AdminLimitResult> {
  if (!ipHash) return allow;
  return store.consume(`public-order:rejected:ip:${ipHash}`, PUBLIC_ORDER_WINDOW_SECONDS, PUBLIC_ORDER_REJECTED_PER_IP);
}
