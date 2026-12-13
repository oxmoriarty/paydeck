/**
 * Read-only configuration check. Reports whether each provider variable is present and plausible.
 * It never returns, logs or formats a value: messages name the variable and the rule only.
 * No imports on purpose, so scripts/check-config.mjs can load it directly with Node.
 */

export type VarState = "ok" | "missing" | "invalid" | "optional_absent";

export interface VarResult {
  name: string;
  required: boolean;
  state: VarState;
  /** Operational explanation. Never contains the value. */
  message: string;
}

export interface GroupResult {
  group: string;
  /** ok when every required variable is ok and no present variable is invalid. */
  ok: boolean;
  vars: VarResult[];
  notes: string[];
}

type Env = Record<string, string | undefined>;

const MIN_RECONCILE_SECRET = 24;
const MIN_RATE_LIMIT_SECRET = 16;
const MAX_TOLERANCE_BPS = 100;

const val = (env: Env, name: string) => (env[name] ?? "").trim();

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

const isLocalHost = (h: string) => h === "localhost" || h === "127.0.0.1";

/** https always, http only for localhost. */
function urlProblem(raw: string): string | null {
  const u = parseUrl(raw);
  if (!u) return "is not a valid absolute URL";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocalHost(u.hostname))) return "must use https";
  if (u.username || u.password) return "must not embed credentials in the URL";
  return null;
}

function make(env: Env, name: string, required: boolean, check: (v: string) => string | null, okMessage = "present and valid"): VarResult {
  const v = val(env, name);
  if (!v) {
    return {
      name,
      required,
      state: required ? "missing" : "optional_absent",
      message: required ? "is required and is not set" : "is not set (optional)",
    };
  }
  const problem = check(v);
  return problem ? { name, required, state: "invalid", message: problem } : { name, required, state: "ok", message: okMessage };
}

const group = (g: string, vars: VarResult[], notes: string[] = []): GroupResult => ({
  group: g,
  vars,
  notes,
  ok: vars.every((v) => (v.required ? v.state === "ok" : v.state !== "invalid")),
});

export function checkCoinGecko(env: Env): GroupResult {
  const notes: string[] = [];
  const base = make(env, "COINGECKO_API_BASE_URL", true, (v) => {
    const p = urlProblem(v);
    if (p) return p;
    const host = new URL(v).hostname;
    return host === "api.coingecko.com" || host === "pro-api.coingecko.com"
      ? null
      : "host must be api.coingecko.com (Demo plan) or pro-api.coingecko.com (paid plan)";
  });
  if (base.state === "ok") {
    const pro = new URL(val(env, "COINGECKO_API_BASE_URL")).hostname.startsWith("pro-api.");
    notes.push(`Base URL implies the ${pro ? "paid (x-cg-pro-api-key)" : "Demo (x-cg-demo-api-key)"} key header. The key must belong to that plan.`);
  }
  return group("CoinGecko", [make(env, "COINGECKO_API_KEY", true, () => null), base], notes);
}

export function checkJupiter(env: Env): GroupResult {
  return group(
    "Jupiter",
    [
      make(env, "JUPITER_API_KEY", false, () => null),
      make(env, "JUPITER_API_BASE_URL", false, (v) => urlProblem(v)),
    ],
    ["Both are optional. Without a key the keyless tier and its stricter rate limits apply."],
  );
}

export function checkSupabase(env: Env): GroupResult {
  const vars = [
    make(env, "NEXT_PUBLIC_SUPABASE_URL", true, (v) => urlProblem(v)),
    make(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY", true, () => null),
    make(env, "SUPABASE_SERVICE_ROLE_KEY", true, (v) =>
      v === val(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY") ? "must not equal the anon key (the service role key is server-only)" : null,
    ),
  ];
  return group("Supabase", vars, [
    "SMTP (Gmail) and the /auth/callback redirect allow-list live in the Supabase dashboard. The app cannot read them, so this check cannot verify them. See SUPABASE_RUNBOOK.md.",
  ]);
}

export function checkSolanaRpc(env: Env): GroupResult {
  const primary = make(env, "SOLANA_RPC_URL", true, (v) => urlProblem(v));
  const fallback = make(env, "SOLANA_RPC_FALLBACK_URL", false, (v) =>
    urlProblem(v) ?? (v === val(env, "SOLANA_RPC_URL") ? "must differ from SOLANA_RPC_URL" : null),
  );
  return group("Solana RPC", [primary, fallback], ["The fallback is used for RPC reads only and only when the primary is unreachable."]);
}

export function checkPayments(env: Env): GroupResult {
  const base58 = (v: string) => (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) ? null : "is not a base58 Solana address");
  return group("Payments", [
    make(env, "SOLANA_USDC_MINT", true, base58),
    make(env, "SOLANA_USDC_TOKEN_PROGRAM", true, base58),
    make(env, "PAYMENT_ORDER_EXPIRY_SECONDS", false, (v) =>
      /^\d+$/.test(v) && Number(v) >= 15 && Number(v) <= 600 ? null : "must be an integer from 15 to 600",
    ),
    make(env, "INVOICE_SETTLEMENT_TOLERANCE_BPS", false, (v) =>
      /^\d{1,3}$/.test(v) && Number(v) <= MAX_TOLERANCE_BPS ? null : `must be an integer from 0 to ${MAX_TOLERANCE_BPS}`,
    ),
    make(env, "TOKEN_2022_TRANSFER_FEE_SUPPORT", false, (v) => (/^(true|false)$/i.test(v) ? null : "must be true or false")),
  ], [
    "INVOICE_SETTLEMENT_TOLERANCE_BPS defaults to 50 when unset. An invalid value is rejected, never defaulted.",
    "TOKEN_2022_TRANSFER_FEE_SUPPORT defaults to off: tokens that charge a Token-2022 transfer fee are rejected as unsupported. Turn it on only after the live fee behavior has been verified.",
  ]);
}

export function checkReconcile(env: Env): GroupResult {
  const secret = (min: number) => (v: string) => (v.length >= min ? null : `must be at least ${min} characters`);
  const reconcile = make(env, "RECONCILE_SECRET", true, secret(MIN_RECONCILE_SECRET));
  const cron = make(env, "CRON_SECRET", false, (v) => secret(MIN_RECONCILE_SECRET)(v) ?? (/^[A-Za-z0-9]+$/.test(v) ? null : "must contain letters and numbers only"));
  return group("Reconciliation", [reconcile, cron], ["The reconcile route stays disabled (403) until a secret of at least 24 characters is set."]);
}

export function checkAdminRateLimits(env: Env): GroupResult {
  const limit = (v: string) => (/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 10000 ? null : "must be an integer from 1 to 10000");
  return group(
    "Admin rate limits",
    [
      make(env, "ADMIN_RATE_LIMIT_READ_PER_MIN", false, limit),
      make(env, "ADMIN_RATE_LIMIT_EVIDENCE_PER_MIN", false, limit),
      make(env, "ADMIN_RATE_LIMIT_MODIFY_PER_MIN", false, limit),
      make(env, "ADMIN_RATE_LIMIT_RELEASE_PER_MIN", false, limit),
      make(env, "ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN", false, limit),
      make(env, "PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN", false, limit),
      make(env, "PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN", false, limit),
      // Production off Vercel without a hop count puts every caller in one shared "unknown" IP bucket.
      make(env, "ADMIN_TRUSTED_PROXY_HOPS", env.NODE_ENV === "production" && !val(env, "VERCEL"), (v) => (/^\d{1,2}$/.test(v) ? null : "must be a small integer")),
    ],
    ["Defaults: reads 60, evidence reads 30, modifications 5, failed invoice release 3, pre auth IP 120 per minute. Public invoice payment orders: 10 per caller (IP and wallet) and 120 per invoice per minute. An invalid value falls back to the default, never to unlimited.", "Outside Vercel in production, ADMIN_TRUSTED_PROXY_HOPS is required: without it all callers share one IP bucket."],
  );
}

export function checkApp(env: Env): GroupResult {
  return group("Application and SIWS", [
    make(env, "NEXT_PUBLIC_APP_URL", true, (v) => urlProblem(v)),
    make(env, "NEXT_PUBLIC_SOLANA_NETWORK", false, (v) => (v === "mainnet-beta" ? null : "must be mainnet-beta")),
    make(env, "SIWS_DOMAIN", true, (v) => (/^[A-Za-z0-9.-]+(:\d+)?$/.test(v) ? null : "must be a bare host (optionally with port), no scheme or path")),
    make(env, "SIWS_URI", true, (v) => urlProblem(v)),
    make(env, "RATE_LIMIT_SECRET", true, (v) => (v.length >= MIN_RATE_LIMIT_SECRET ? null : `must be at least ${MIN_RATE_LIMIT_SECRET} characters`)),
  ]);
}

export function checkEmbeddedWallets(env: Env): GroupResult {
  const pub = val(env, "NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY");
  const shield = val(env, "NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY");
  const notes = ["Optional. Embedded wallets (Openfort) are on only when BOTH publishable keys are set. Otherwise nothing Openfort related is shown or loaded. Paydeck needs no Openfort secret key."];
  if ((pub && !shield) || (!pub && shield)) {
    notes.push("Only one of NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY and NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY is set, so embedded wallets stay OFF. Set both or neither.");
  }
  return group(
    "Embedded wallets (Openfort)",
    [
      make(env, "NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY", false, (v) => (/^pk_(test|live)_[A-Za-z0-9_-]{8,200}$/.test(v) ? null : "does not look like an Openfort publishable key (pk_test_ or pk_live_)")),
      make(env, "NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY", false, (v) => (/^[A-Za-z0-9_-]{8,200}$/.test(v) ? null : "does not look like a Shield publishable key")),
      make(env, "NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL", false, (v) => {
        const p = urlProblem(v);
        if (p) return p;
        const u = new URL(v);
        if (u.protocol !== "https:") return "must use https";
        if (u.search || u.hash) return "must not carry a query string or fragment (it is public)";
        return val(env, "SOLANA_RPC_URL") && v === val(env, "SOLANA_RPC_URL") ? "must not equal SOLANA_RPC_URL (that one is server only and may hold a key)" : null;
      }),
    ],
    notes,
  );
}

export function checkConfig(env: Env): GroupResult[] {
  return [checkApp(env), checkSupabase(env), checkCoinGecko(env), checkJupiter(env), checkSolanaRpc(env), checkPayments(env), checkReconcile(env), checkAdminRateLimits(env), checkEmbeddedWallets(env)];
}

/** Variables that block a live check. Used to record BLOCKED status with the exact names. */
export function missingRequired(results: GroupResult[]): string[] {
  return results.flatMap((g) => g.vars.filter((v) => v.required && v.state !== "ok").map((v) => v.name));
}

export function formatReport(results: GroupResult[]): string {
  const lines: string[] = [];
  for (const g of results) {
    lines.push(`${g.ok ? "OK     " : "PROBLEM"} ${g.group}`);
    for (const v of g.vars) lines.push(`    ${v.state.padEnd(15)} ${v.name}${v.state === "ok" ? "" : ` ${v.message}`}`);
    for (const n of g.notes) lines.push(`    note: ${n}`);
  }
  const missing = missingRequired(results);
  lines.push("", missing.length ? `Live checks BLOCKED. Required variables not ok: ${missing.join(", ")}` : "All required variables are present and plausible. Live checks may be attempted by the operator.");
  return lines.join("\n");
}
