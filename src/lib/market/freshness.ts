import { FRESH_MAX_MS, USABLE_MAX_MS } from "./config";

/** Price freshness policy from COINGECKO_INTEGRATION.md. Thresholds live in config.ts. */
export { FRESH_MAX_MS, USABLE_MAX_MS };

export type Freshness = "fresh" | "usable" | "stale";

export function classifyAge(ageMs: number): Freshness {
  if (!Number.isFinite(ageMs) || ageMs < 0) return "stale";
  if (ageMs <= FRESH_MAX_MS) return "fresh";
  if (ageMs <= USABLE_MAX_MS) return "usable";
  return "stale";
}

/**
 * What to do with market data of a given age when a payment is about to proceed:
 * `use` (<= 2 min), `refresh` (2 to 5 min, refresh first), `refresh_or_disable` (> 5 min, refresh and
 * disable the token when reliable data cannot be obtained).
 */
export type PaymentFreshnessAction = "use" | "refresh" | "refresh_or_disable";

export function paymentFreshnessAction(ageMs: number): PaymentFreshnessAction {
  const f = classifyAge(ageMs);
  return f === "fresh" ? "use" : f === "usable" ? "refresh" : "refresh_or_disable";
}

export class TtlCache<T> {
  private entries = new Map<string, { value: T; fetchedAt: number }>();
  constructor(
    private now: () => number = () => Date.now(),
    private maxEntries = 500,
  ) {}

  get(key: string): { value: T; fetchedAt: number; ageMs: number } | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    return { ...e, ageMs: this.now() - e.fetchedAt };
  }

  set(key: string, value: T, fetchedAt = this.now()): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, fetchedAt });
  }
}
