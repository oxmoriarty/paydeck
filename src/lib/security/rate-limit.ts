export interface RateLimitStore {
  /** Returns true when the call is within the limit. */
  hit(key: string, windowSeconds: number, max: number): Promise<boolean>;
}

/** Single process store for local development and tests. Not shared across serverless instances. */
export class MemoryRateLimitStore implements RateLimitStore {
  private counters = new Map<string, { windowStart: number; hits: number }>();
  constructor(private now: () => number = () => Date.now()) {}

  async hit(key: string, windowSeconds: number, max: number): Promise<boolean> {
    const windowMs = windowSeconds * 1000;
    const windowStart = Math.floor(this.now() / windowMs) * windowMs;
    const entry = this.counters.get(key);
    if (!entry || entry.windowStart !== windowStart) {
      this.counters.set(key, { windowStart, hits: 1 });
      return max >= 1;
    }
    entry.hits += 1;
    return entry.hits <= max;
  }
}

export type RateLimitPolicy = { name: string; windowSeconds: number; max: number };

export const POLICIES = {
  usernameLoginIp: { name: "username-login-ip", windowSeconds: 600, max: 20 },
  usernameLoginAccount: { name: "username-login-account", windowSeconds: 600, max: 8 },
  walletChallengeIp: { name: "wallet-challenge-ip", windowSeconds: 600, max: 30 },
  walletChallengeWallet: { name: "wallet-challenge-wallet", windowSeconds: 600, max: 10 },
  walletVerifyIp: { name: "wallet-verify-ip", windowSeconds: 600, max: 30 },
  recoveryEmailCodeUser: { name: "recovery-email-code-user", windowSeconds: 600, max: 3 },
  usernameAvailability: { name: "username-availability", windowSeconds: 60, max: 30 },
  tokenList: { name: "token-list", windowSeconds: 60, max: 30 },
  tokenSearch: { name: "token-search", windowSeconds: 60, max: 20 },
  /** Per client address backstop for name and symbol search, which costs a CoinGecko call. */
  tokenSearchIp: { name: "token-search-ip", windowSeconds: 600, max: 120 },
  tokenEligibility: { name: "token-eligibility", windowSeconds: 60, max: 20 },
  paymentOrder: { name: "payment-order", windowSeconds: 60, max: 10 },
  paymentExecute: { name: "payment-execute", windowSeconds: 60, max: 10 },
  paymentReconcile: { name: "payment-reconcile", windowSeconds: 60, max: 30 },
  recipientResolve: { name: "recipient-resolve", windowSeconds: 60, max: 15 },
  recipientResolveIp: { name: "recipient-resolve-ip", windowSeconds: 600, max: 60 },
  invoiceCreate: { name: "invoice-create", windowSeconds: 60, max: 20 },
  requestCreate: { name: "request-create", windowSeconds: 60, max: 20 },
  publicInvoice: { name: "public-invoice", windowSeconds: 60, max: 60 },
  publicInvoiceOrder: { name: "public-invoice-order", windowSeconds: 60, max: 10 },
  /** Per invoice reference, across all addresses, so one invoice link cannot be used to hammer the chain RPC. */
  publicInvoiceOrderReference: { name: "public-invoice-order-reference", windowSeconds: 60, max: 30 },
  publicPaymentRead: { name: "public-payment-read", windowSeconds: 60, max: 60 },
  /** Receipt image and PDF downloads, per signed in account or per client address for a guest. Rendering costs CPU. */
  receiptFile: { name: "receipt-file", windowSeconds: 60, max: 20 },
  fxRates: { name: "fx-rates", windowSeconds: 60, max: 30 },
  refundCreate: { name: "refund-create", windowSeconds: 60, max: 10 },
  refundVerify: { name: "refund-verify", windowSeconds: 60, max: 30 },
  /** Paydeck passkey check: challenge, register, enable and disable calls per account. */
  passkeyAttempt: { name: "passkey-attempt", windowSeconds: 60, max: 20 },
  /** Passkey check reset: email code, verify, request and complete calls per account. Cancel is not rate limited. */
  passkeyResetUser: { name: "passkey-reset-user", windowSeconds: 600, max: 10 },
  /** Password changed alert email: per account, so the route cannot be used to spam an inbox. */
  passwordChangedAlert: { name: "password-changed-alert", windowSeconds: 3600, max: 3 },
  onboardingProfile: { name: "onboarding-profile", windowSeconds: 600, max: 10 },
} as const satisfies Record<string, RateLimitPolicy>;

/**
 * Checks every (policy, subject) pair. Subjects are hashed or already opaque
 * identifiers, never raw emails. Returns false if any limit is exceeded.
 */
export async function checkRateLimits(
  store: RateLimitStore,
  checks: Array<{ policy: RateLimitPolicy; subject: string }>,
): Promise<boolean> {
  let allowed = true;
  for (const { policy, subject } of checks) {
    const ok = await store.hit(`${policy.name}:${subject}`, policy.windowSeconds, policy.max);
    if (!ok) allowed = false;
  }
  return allowed;
}
