import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { MemoryRateLimitStore, type RateLimitStore } from "@/lib/security/rate-limit";

class SupabaseRateLimitStore implements RateLimitStore {
  async hit(key: string, windowSeconds: number, max: number): Promise<boolean> {
    const { data, error } = await adminClient().rpc("consume_rate_limit", {
      p_key: key,
      p_window_seconds: windowSeconds,
      p_max: max,
    });
    // Fail closed: if the limiter is unavailable, deny.
    if (error || typeof data !== "boolean") return false;
    return data;
  }
}

const memory = new MemoryRateLimitStore();

export function rateLimitStore(): RateLimitStore {
  // The in memory store is only for local development without a database.
  if (process.env.NODE_ENV !== "production" && !process.env.SUPABASE_SERVICE_ROLE_KEY) return memory;
  return new SupabaseRateLimitStore();
}
