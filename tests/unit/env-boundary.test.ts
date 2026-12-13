import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const SERVER_ONLY_NAMES = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "COINGECKO_API_KEY",
  "JUPITER_API_KEY",
  "SOLANA_RPC_URL",
  "SOLANA_RPC_FALLBACK_URL",
  "RATE_LIMIT_SECRET",
  "RECONCILE_SECRET",
  "CRON_SECRET",
  "SMTP_PASS",
];

describe("environment boundary", () => {
  it("only the documented NEXT_PUBLIC variables exist and none is a secret", () => {
    const files = [...walk(path.join(root, "src")), ...walk(path.join(root, "scripts")), path.join(root, ".env.example"), path.join(root, "vercel.json")];
    const found = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)) found.add(m[0]);
    expect([...found].sort()).toEqual(["NEXT_PUBLIC_APP_URL", "NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY", "NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY", "NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL", "NEXT_PUBLIC_SOLANA_NETWORK", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL"]);
  });

  it("server only secrets are read only from server modules, never from client components", () => {
    const offenders: string[] = [];
    for (const f of walk(path.join(root, "src")).filter((p) => /\.(ts|tsx)$/.test(p))) {
      const text = readFileSync(f, "utf8");
      const isClient = /^\s*["']use client["']/.test(text);
      if (isClient && SERVER_ONLY_NAMES.some((n) => text.includes(n))) offenders.push(path.relative(root, f));
    }
    expect(offenders).toEqual([]);
  });

  it("the settlement function is reachable only from the server payment store", () => {
    const users = walk(path.join(root, "src"))
      .filter((p) => /\.(ts|tsx)$/.test(p) && /["']settle_payment["']/.test(readFileSync(p, "utf8")))
      .map((p) => path.relative(root, p));
    expect(users).toEqual(["src/lib/payments/store.ts"]);
  });

  it("the built client bundle contains no server only variable name (runs when .next exists)", () => {
    const dir = path.join(root, ".next/static");
    if (!existsSync(dir)) return;
    const hits: string[] = [];
    for (const f of walk(dir).filter((p) => /\.(js|css|map|html|json)$/.test(p))) {
      const text = readFileSync(f, "utf8");
      for (const n of SERVER_ONLY_NAMES) if (text.includes(n)) hits.push(`${path.relative(root, f)}: ${n}`);
    }
    expect(hits).toEqual([]);
  });

  it("the cron routes in vercel.json exist and the reconcile route needs a secret", () => {
    const cfg = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8")) as { crons: { path: string }[] };
    for (const c of cfg.crons) expect(existsSync(path.join(root, "src/app", c.path, "route.ts")), c.path).toBe(true);
    const route = readFileSync(path.join(root, "src/app/api/internal/payments/reconcile/route.ts"), "utf8");
    expect(route).toMatch(/RECONCILE_SECRET/);
  });
});
