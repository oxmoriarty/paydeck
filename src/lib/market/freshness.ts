/** Price freshness policy from COINGECKO_INTEGRATION.md. */
export const FRESH_MAX_MS = 2 * 60 * 1000;
export const USABLE_MAX_MS = 5 * 60 * 1000;

export type Freshness = "fresh" | "usable" | "stale";

export function classifyAge(ageMs: number): Freshness {
  if (!Number.isFinite(ageMs) || ageMs < 0) return "stale";
  if (ageMs <= FRESH_MAX_MS) return "fresh";
  if (ageMs <= USABLE_MAX_MS) return "usable";
  return "stale";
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
