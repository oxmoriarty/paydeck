import "server-only";
import { json } from "@/lib/api/respond";
import { logError, logWarn } from "@/lib/log";
import {
  adminIpHash,
  adminLimitsFromEnv,
  checkAdminLimits,
  checkPreauthIpLimit,
  MemoryAdminLimitStore,
  type AdminLimitCategory,
  type AdminLimitResult,
  type AdminLimitStore,
} from "@/lib/security/admin-rate-limit";
import { trustedClientIp } from "@/lib/security/ip";
import { supabaseRpc } from "@/server/payments";
import { adminUser } from "./index";

/** Shared counters in Postgres, so every instance sees the same state. */
class SupabaseAdminLimitStore implements AdminLimitStore {
  async consume(key: string, windowSeconds: number, max: number): Promise<AdminLimitResult> {
    const data = (await supabaseRpc("consume_rate_limit_window", { p_key: key, p_window_seconds: windowSeconds, p_max: max })) as unknown;
    const row = Array.isArray(data) ? data[0] : data;
    const r = row as { allowed?: unknown; retry_after_seconds?: unknown } | null | undefined;
    if (!r || typeof r.allowed !== "boolean") throw new Error("limiter_bad_response");
    return { allowed: r.allowed, retryAfterSeconds: Number(r.retry_after_seconds) || 1 };
  }
}

const memory = new MemoryAdminLimitStore();

let testOverride: AdminLimitStore | null = null;

/** Test hook. Ignored outside NODE_ENV=test so production can never be redirected to another store. */
export function setAdminLimitStoreForTests(store: AdminLimitStore | null) {
  if (process.env.NODE_ENV === "test") testOverride = store;
}

export function adminLimitStore(): AdminLimitStore {
  if (testOverride && process.env.NODE_ENV === "test") return testOverride;
  // Only local development without a database may use process memory. Production never does.
  if (process.env.NODE_ENV !== "production" && !process.env.SUPABASE_SERVICE_ROLE_KEY) return memory;
  return new SupabaseAdminLimitStore();
}

function tooMany(retryAfterSeconds: number) {
  const res = json({ error: "rate_limited", message: "Too many requests. Try again later." }, 429);
  res.headers.set("Retry-After", String(Math.max(1, Math.ceil(retryAfterSeconds))));
  return res;
}

function unavailable() {
  const res = json({ error: "temporarily_unavailable", message: "Try again shortly." }, 503);
  res.headers.set("Retry-After", "30");
  return res;
}

/**
 * Entry point of every admin API route. Order: IP flood limit, authentication, admin authorization,
 * per administrator and per IP category limits. The route handler (and its audit rows) only run when
 * this returns an admin. If the limiter store is unreachable the request is refused (fail closed).
 * Non admins and anonymous users still receive the same 404, never a 429 that reveals the route.
 */
export async function guardAdminRoute(
  request: Request,
  categories: AdminLimitCategory[],
): Promise<{ admin: { id: string } } | { response: Response }> {
  const limits = adminLimitsFromEnv(process.env);
  const store = adminLimitStore();
  const secret = process.env.RATE_LIMIT_SECRET || "";
  if (!secret && process.env.NODE_ENV === "production") {
    logError("admin_rate_limit_unconfigured");
    return { response: unavailable() };
  }
  const ipHash = adminIpHash(secret || "dev-only-rate-limit-secret", trustedClientIp(request.headers));
  try {
    const pre = await checkPreauthIpLimit(store, limits, ipHash);
    if (!pre.allowed) {
      logWarn("admin_rate_limited", { scope: "preauth_ip" });
      return { response: tooMany(pre.retryAfterSeconds) };
    }
    const admin = await adminUser();
    if (!admin) return { response: json({ error: "not_found", message: "Not found." }, 404) };
    const r = await checkAdminLimits(store, limits, { categories, adminId: admin.id, ipHash });
    if (!r.allowed) {
      logWarn("admin_rate_limited", { scope: categories.join("+") });
      return { response: tooMany(r.retryAfterSeconds) };
    }
    return { admin };
  } catch (e) {
    logError("admin_rate_limit_unavailable", { name: e instanceof Error ? e.name : "unknown" });
    return { response: unavailable() };
  }
}

