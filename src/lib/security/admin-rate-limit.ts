/**
 * Admin API rate limits. Pure logic: configuration, key building and the decision. The shared
 * counter lives in Postgres (`consume_rate_limit_window`), see src/server/admin/guard.ts.
 * Rate limiting never replaces authentication, authorization or audit logging.
 */
import { hmacHex } from "./hash";

export type AdminLimitCategory = "read" | "evidence" | "modify" | "release";

export const ADMIN_WINDOW_SECONDS = 60;

export const ADMIN_LIMIT_DEFAULTS = {
  read: 60,
  evidence: 30,
  modify: 5,
  release: 3,
  preauthIp: 120,
} as const;

export const ADMIN_LIMIT_ENV = {
  read: "ADMIN_RATE_LIMIT_READ_PER_MIN",
  evidence: "ADMIN_RATE_LIMIT_EVIDENCE_PER_MIN",
  modify: "ADMIN_RATE_LIMIT_MODIFY_PER_MIN",
  release: "ADMIN_RATE_LIMIT_RELEASE_PER_MIN",
  preauthIp: "ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN",
} as const;

export type AdminLimits = Record<keyof typeof ADMIN_LIMIT_DEFAULTS, number>;

export const MAX_ADMIN_LIMIT = 10_000;

/** Valid values are integers from 1 to 10000. Anything else falls back to the default, never to "unlimited". */
export function parseAdminLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = raw.trim();
  if (!/^\d{1,5}$/.test(v)) return fallback;
  const n = Number(v);
  return n >= 1 && n <= MAX_ADMIN_LIMIT ? n : fallback;
}

export function adminLimitsFromEnv(env: Record<string, string | undefined>): AdminLimits {
  const out = {} as AdminLimits;
  for (const k of Object.keys(ADMIN_LIMIT_DEFAULTS) as Array<keyof AdminLimits>) {
    out[k] = parseAdminLimit(env[ADMIN_LIMIT_ENV[k]], ADMIN_LIMIT_DEFAULTS[k]);
  }
  return out;
}

export type AdminLimitResult = { allowed: boolean; retryAfterSeconds: number };

/** Atomic shared counter. Throws when the backing store is unavailable (callers fail closed). */
export interface AdminLimitStore {
  consume(key: string, windowSeconds: number, max: number): Promise<AdminLimitResult>;
}

/**
 * Consumes the IP bucket and the administrator bucket of every listed category. When a route belongs to
 * several categories every bucket is charged, so the strictest limit decides. Every bucket is charged
 * even after one is exceeded, which makes rejected and failed requests count too.
 * Keys hold only opaque ids: the admin uuid and an HMAC of the IP.
 */
export async function checkAdminLimits(
  store: AdminLimitStore,
  limits: AdminLimits,
  input: { categories: AdminLimitCategory[]; adminId: string; ipHash: string },
): Promise<AdminLimitResult> {
  const calls: Array<Promise<AdminLimitResult>> = [];
  for (const c of input.categories) {
    calls.push(store.consume(`admin:${c}:user:${input.adminId}`, ADMIN_WINDOW_SECONDS, limits[c]));
    calls.push(store.consume(`admin:${c}:ip:${input.ipHash}`, ADMIN_WINDOW_SECONDS, limits[c]));
  }
  const results = await Promise.all(calls);
  return combine(results);
}

/** Flood protection before authentication. Keyed by IP only. */
export async function checkPreauthIpLimit(store: AdminLimitStore, limits: AdminLimits, ipHash: string): Promise<AdminLimitResult> {
  return store.consume(`admin:preauth:ip:${ipHash}`, ADMIN_WINDOW_SECONDS, limits.preauthIp);
}

function combine(results: AdminLimitResult[]): AdminLimitResult {
  const denied = results.filter((r) => !r.allowed);
  if (denied.length === 0) return { allowed: true, retryAfterSeconds: 0 };
  return { allowed: false, retryAfterSeconds: Math.max(...denied.map((r) => r.retryAfterSeconds)) };
}

export function adminIpHash(secret: string, ip: string): string {
  return hmacHex(secret, `admin-ip:${ip}`).slice(0, 32);
}

/** In memory store with an injectable clock. Local development and unit tests only, never production. */
export class MemoryAdminLimitStore implements AdminLimitStore {
  private counters = new Map<string, { windowStart: number; hits: number }>();
  constructor(private now: () => number = () => Date.now()) {}
  async consume(key: string, windowSeconds: number, max: number): Promise<AdminLimitResult> {
    const windowMs = windowSeconds * 1000;
    const t = this.now();
    const windowStart = Math.floor(t / windowMs) * windowMs;
    const e = this.counters.get(key);
    const hits = e && e.windowStart === windowStart ? e.hits + 1 : 1;
    this.counters.set(key, { windowStart, hits });
    return { allowed: hits <= max, retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000)) };
  }
}
