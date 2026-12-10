import { describe, expect, it } from "vitest";
import { checkAdminRateLimits, checkConfig, checkCoinGecko, checkPayments, checkReconcile, checkSolanaRpc, checkSupabase, formatReport, missingRequired } from "@/lib/config-check";
import { parseToleranceBps } from "@/lib/invoices/settlement";

const good = {
  NEXT_PUBLIC_APP_URL: "https://paydeck.example",
  NEXT_PUBLIC_SOLANA_NETWORK: "mainnet-beta",
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-value-xyz",
  SUPABASE_SERVICE_ROLE_KEY: "service-value-xyz",
  COINGECKO_API_KEY: "cg-secret-value",
  COINGECKO_API_BASE_URL: "https://api.coingecko.com/api/v3",
  SOLANA_RPC_URL: "https://rpc.example/key-secret-segment",
  SOLANA_USDC_MINT: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  SOLANA_USDC_TOKEN_PROGRAM: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  SIWS_DOMAIN: "paydeck.example",
  SIWS_URI: "https://paydeck.example",
  RATE_LIMIT_SECRET: "r".repeat(20),
  RECONCILE_SECRET: "s".repeat(30),
};

describe("config check", () => {
  it("passes a complete configuration", () => {
    const r = checkConfig(good);
    expect(r.every((g) => g.ok)).toBe(true);
    expect(missingRequired(r)).toEqual([]);
  });

  it("an empty environment lists every required variable as blocked", () => {
    const r = checkConfig({});
    const missing = missingRequired(r);
    for (const n of ["COINGECKO_API_KEY", "COINGECKO_API_BASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SOLANA_RPC_URL", "RECONCILE_SECRET"]) {
      expect(missing).toContain(n);
    }
    expect(formatReport(r)).toContain("Live checks BLOCKED");
  });

  it("treats whitespace-only values as missing", () => {
    expect(missingRequired(checkConfig({ ...good, COINGECKO_API_KEY: "   " }))).toEqual(["COINGECKO_API_KEY"]);
  });

  it("never prints a value, valid or invalid", () => {
    const bad = { ...good, COINGECKO_API_BASE_URL: "https://evil.example/leak-me", RECONCILE_SECRET: "short-leak-me", SOLANA_RPC_FALLBACK_URL: "http://user:pw-leak-me@x.example" };
    const report = formatReport(checkConfig({ ...good, ...bad }));
    for (const secret of ["cg-secret-value", "key-secret-segment", "anon-value-xyz", "service-value-xyz", "leak-me", "pw-leak-me", "s".repeat(30)]) {
      expect(report).not.toContain(secret);
    }
  });

  it("CoinGecko requires an explicit official host and reports the plan header", () => {
    expect(checkCoinGecko({ ...good, COINGECKO_API_BASE_URL: "https://other.example" }).ok).toBe(false);
    expect(checkCoinGecko({ ...good, COINGECKO_API_BASE_URL: "http://api.coingecko.com" }).ok).toBe(false);
    expect(checkCoinGecko({ ...good, COINGECKO_API_BASE_URL: "https://pro-api.coingecko.com/api/v3" }).notes.join()).toContain("x-cg-pro-api-key");
    expect(checkCoinGecko(good).notes.join()).toContain("x-cg-demo-api-key");
  });

  it("Supabase service role key must differ from the anon key", () => {
    expect(checkSupabase({ ...good, SUPABASE_SERVICE_ROLE_KEY: good.NEXT_PUBLIC_SUPABASE_ANON_KEY }).ok).toBe(false);
    expect(checkSupabase({ ...good, NEXT_PUBLIC_SUPABASE_URL: "not a url" }).ok).toBe(false);
  });

  it("RPC fallback is optional but must be a different valid URL", () => {
    expect(checkSolanaRpc(good).ok).toBe(true);
    expect(checkSolanaRpc({ ...good, SOLANA_RPC_FALLBACK_URL: good.SOLANA_RPC_URL }).ok).toBe(false);
    expect(checkSolanaRpc({ ...good, SOLANA_RPC_FALLBACK_URL: "https://fallback.example" }).ok).toBe(true);
  });

  it("reconcile secret needs 24 characters and CRON_SECRET alphanumerics", () => {
    expect(checkReconcile({ RECONCILE_SECRET: "a".repeat(23) }).ok).toBe(false);
    expect(checkReconcile({ RECONCILE_SECRET: "a".repeat(24) }).ok).toBe(true);
    expect(checkReconcile({ RECONCILE_SECRET: "a".repeat(24), CRON_SECRET: "a".repeat(24) + "!" }).ok).toBe(false);
  });

  it("tolerance validation matches the runtime parser", () => {
    for (const v of ["0", "50", "100", "101", "10000", "10001", "-1", "1.5", "abc", "007", "100000"]) {
      let runtimeOk = true;
      try {
        parseToleranceBps(v);
      } catch {
        runtimeOk = false;
      }
      expect(checkPayments({ ...good, INVOICE_SETTLEMENT_TOLERANCE_BPS: v }).ok, v).toBe(runtimeOk);
    }
  });
});

describe("admin rate limit config", () => {
  it("is optional and rejects invalid values", () => {
    expect(checkAdminRateLimits({}).ok).toBe(true);
    expect(checkAdminRateLimits({ ADMIN_RATE_LIMIT_MODIFY_PER_MIN: "5", ADMIN_TRUSTED_PROXY_HOPS: "1" }).ok).toBe(true);
    expect(checkAdminRateLimits({ ADMIN_RATE_LIMIT_MODIFY_PER_MIN: "0" }).ok).toBe(false);
    expect(checkAdminRateLimits({ NODE_ENV: "production" }).ok).toBe(false);
    expect(checkAdminRateLimits({ NODE_ENV: "production", VERCEL: "1" }).ok).toBe(true);
    expect(checkAdminRateLimits({ NODE_ENV: "production", ADMIN_TRUSTED_PROXY_HOPS: "1" }).ok).toBe(true);
    expect(checkAdminRateLimits({ ADMIN_RATE_LIMIT_READ_PER_MIN: "many" }).ok).toBe(false);
  });
});
