import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkConfig, checkEmbeddedWallets } from "@/lib/config-check";
import { DEFAULT_PRIVY_SOLANA_RPC_URL, embeddedConfig, parseWalletKind } from "@/lib/embedded/config";
import { embeddedSolanaAddresses, lookupEmbeddedWallets, privyOwnsAddress, type Fetch } from "@/lib/embedded/privy-lookup";
import { signerKindFor } from "@/lib/embedded/signer-kind";
import { buildCsp } from "@/lib/security/csp";

const ID = "cm3np4u9j001rc8b73seqmqqk";

describe("embeddedConfig (env gating)", () => {
  it("is off with nothing set", () => {
    expect(embeddedConfig({})).toEqual({ enabled: false });
  });
  it("is off when only one of the two variables is set", () => {
    expect(embeddedConfig({ NEXT_PUBLIC_PRIVY_APP_ID: ID })).toEqual({ enabled: false });
    expect(embeddedConfig({ PRIVY_APP_SECRET: "secret" })).toEqual({ enabled: false });
    expect(embeddedConfig({ NEXT_PUBLIC_PRIVY_APP_ID: "  ", PRIVY_APP_SECRET: "s" })).toEqual({ enabled: false });
  });
  it("is off for an app id that is not plausible", () => {
    expect(embeddedConfig({ NEXT_PUBLIC_PRIVY_APP_ID: "a b", PRIVY_APP_SECRET: "s" })).toEqual({ enabled: false });
  });
  it("is on with both set and defaults the refund RPC", () => {
    expect(embeddedConfig({ NEXT_PUBLIC_PRIVY_APP_ID: ID, PRIVY_APP_SECRET: "s" })).toEqual({
      enabled: true,
      appId: ID,
      appSecret: "s",
      solanaRpcUrl: DEFAULT_PRIVY_SOLANA_RPC_URL,
    });
  });
  it("accepts only an https RPC override", () => {
    const base = { NEXT_PUBLIC_PRIVY_APP_ID: ID, PRIVY_APP_SECRET: "s" };
    expect(embeddedConfig({ ...base, NEXT_PUBLIC_PRIVY_SOLANA_RPC_URL: "https://rpc.example.com" })).toMatchObject({ solanaRpcUrl: "https://rpc.example.com" });
    expect(embeddedConfig({ ...base, NEXT_PUBLIC_PRIVY_SOLANA_RPC_URL: "http://rpc.example.com" })).toMatchObject({ solanaRpcUrl: DEFAULT_PRIVY_SOLANA_RPC_URL });
    expect(embeddedConfig({ ...base, NEXT_PUBLIC_PRIVY_SOLANA_RPC_URL: "https://u:p@rpc.example.com" })).toMatchObject({ solanaRpcUrl: DEFAULT_PRIVY_SOLANA_RPC_URL });
  });
});

describe("config check", () => {
  it("never fails the check when Privy is unset and the group is optional", () => {
    const g = checkEmbeddedWallets({});
    expect(g.ok).toBe(true);
    expect(g.vars.every((v) => !v.required)).toBe(true);
    expect(checkConfig({}).some((x) => x.group === "Embedded wallets (Privy)")).toBe(true);
  });
  it("notes a half configuration and keeps values out of messages", () => {
    const g = checkEmbeddedWallets({ NEXT_PUBLIC_PRIVY_APP_ID: ID });
    expect(g.notes.join(" ")).toMatch(/stay OFF/);
    expect(JSON.stringify(g)).not.toContain(ID);
  });
  it("flags a secret equal to the app id and a non https RPC", () => {
    const g = checkEmbeddedWallets({ NEXT_PUBLIC_PRIVY_APP_ID: ID, PRIVY_APP_SECRET: ID, NEXT_PUBLIC_PRIVY_SOLANA_RPC_URL: "http://x.example" });
    expect(g.ok).toBe(false);
  });
});

describe("wallet kind fail safe", () => {
  it("is external unless exactly embedded", () => {
    for (const v of [undefined, null, "", "external", "EMBEDDED", "custodial", 1, {}]) expect(parseWalletKind(v)).toBe("external");
    expect(parseWalletKind("embedded")).toBe("embedded");
  });
});

describe("signer selection", () => {
  it("a guest is always external, a member follows the stored kind", () => {
    expect(signerKindFor({ guest: true, walletKind: "embedded" })).toBe("external");
    expect(signerKindFor({ guest: false, walletKind: "embedded" })).toBe("embedded");
    expect(signerKindFor({ guest: false, walletKind: "external" })).toBe("external");
  });
});

describe("CSP", () => {
  const off = buildCsp({ nonce: "n", supabaseUrl: "https://x.supabase.co", isDev: false });
  const on = buildCsp({ nonce: "n", supabaseUrl: "https://x.supabase.co", isDev: false, privySolanaRpcUrl: DEFAULT_PRIVY_SOLANA_RPC_URL });
  it("has no Privy host and no frame-src when disabled", () => {
    expect(off).not.toMatch(/privy|walletconnect|walletlink|cloudflare/);
    expect(off).not.toContain("frame-src");
    expect(off).not.toContain("child-src");
  });
  it("adds the hosts Privy documents when enabled", () => {
    expect(on).toContain("frame-src https://auth.privy.io");
    expect(on).toContain("child-src https://auth.privy.io");
    expect(on).toContain("https://*.rpc.privy.systems");
    expect(on).toMatch(/connect-src [^;]*https:\/\/auth\.privy\.io/);
    expect(on).toMatch(/connect-src [^;]*https:\/\/api\.mainnet-beta\.solana\.com/);
    expect(on).toMatch(/connect-src [^;]*wss:\/\/api\.mainnet-beta\.solana\.com/);
  });
  it("does not loosen scripts or framing of Paydeck itself", () => {
    expect(on).toContain("script-src 'self' 'nonce-n' 'strict-dynamic';");
    expect(on).toContain("frame-ancestors 'none'");
    expect(on).not.toContain("unsafe-eval");
  });
});

const wallet = (over: Record<string, unknown> = {}) => ({
  type: "wallet",
  chain_type: "solana",
  wallet_client: "privy",
  connector_type: "embedded",
  address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  ...over,
});

describe("Privy ownership lookup (server side binding)", () => {
  it("lists only Solana wallets Privy created", () => {
    const user = {
      linked_accounts: [
        wallet(),
        wallet({ chain_type: "ethereum", address: "0xabc" }),
        wallet({ wallet_client: "unknown", connector_type: "injected", address: "ExternalAddr" }),
        { type: "email", address: "a@b.c" },
        null,
      ],
    };
    expect(embeddedSolanaAddresses(user)).toEqual(["9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"]);
    expect(embeddedSolanaAddresses(null)).toEqual([]);
    expect(embeddedSolanaAddresses({ linked_accounts: "x" })).toEqual([]);
  });

  const cfg = { appId: ID, appSecret: "s3cret" };
  const ok = (body: unknown, status = 200): Fetch => async () => new Response(JSON.stringify(body), { status });

  it("sends the custom auth id with Basic auth and the app id header", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const f: Fetch = async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ linked_accounts: [] }), { status: 200 });
    };
    await lookupEmbeddedWallets(cfg, "user-1", f);
    expect(seen!.url).toBe("https://api.privy.io/v1/users/custom_auth/id");
    expect(seen!.init.method).toBe("POST");
    expect(JSON.parse(String(seen!.init.body))).toEqual({ custom_user_id: "user-1" });
    const h = seen!.init.headers as Record<string, string>;
    expect(h["privy-app-id"]).toBe(ID);
    expect(h.Authorization).toBe(`Basic ${Buffer.from(`${ID}:s3cret`).toString("base64")}`);
  });
  it("owned only when the address is in the account's Privy wallets", async () => {
    const f = ok({ linked_accounts: [wallet()] });
    expect(await privyOwnsAddress(cfg, "u", "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", f)).toBe("owned");
    expect(await privyOwnsAddress(cfg, "u", "SomeoneElsesAddress11111111111111111111111", f)).toBe("not_owned");
  });
  it("an unknown Privy user is not_owned, an outage is unavailable (never owned)", async () => {
    expect(await privyOwnsAddress(cfg, "u", "a", ok({}, 404))).toBe("not_owned");
    expect(await privyOwnsAddress(cfg, "u", "a", ok({}, 500))).toBe("unavailable");
    expect(await privyOwnsAddress(cfg, "u", "a", ok({}, 401))).toBe("unavailable");
    expect(
      await privyOwnsAddress(cfg, "u", "a", async () => {
        throw new Error("network");
      }),
    ).toBe("unavailable");
  });
});

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const src = files("src").map((p) => ({ p: p.replace(/\\/g, "/"), text: readFileSync(p, "utf8") }));
const read = (p: string) => readFileSync(p, "utf8");

describe("Privy is lazy and inert when disabled (source scan)", () => {
  it("only the lazily loaded host imports Privy", () => {
    const importers = src.filter((f) => /from ["']@privy-io\//.test(f.text)).map((f) => f.p);
    expect(importers).toEqual(["src/features/embedded/privy-host.tsx"]);
  });
  it("the host is reached only through a dynamic, client only import", () => {
    const mount = read("src/features/embedded/embedded-mount.tsx");
    expect(mount).toMatch(/dynamic\(\(\) => import\("\.\/privy-host"\), \{ ssr: false \}\)/);
    const hostImporters = src.filter((f) => /(?:from|import\()\s*["'][^"']*privy-host["']/.test(f.text) && f.p !== "src/features/embedded/privy-host.tsx").map((f) => f.p);
    expect(hostImporters).toEqual(["src/features/embedded/embedded-mount.tsx"]);
    expect(src.filter((f) => /import\s+PrivyHost|import\s+\{[^}]*\}\s+from ["'][^"']*privy-host/.test(f.text))).toEqual([]);
  });
  it("the mount renders nothing unless the server says enabled, and only loads for an embedded wallet or a person creating one", () => {
    const mount = read("src/features/embedded/embedded-mount.tsx");
    expect(mount).toContain("if (!info.enabled) return null;");
    expect(mount).toContain('if (!creating && info.kind !== "embedded") return null;');
  });
  it("no layout or shared provider mounts Privy", () => {
    for (const f of src.filter((x) => /(layout|providers?)\.tsx$/.test(x.p))) expect(f.text, f.p).not.toMatch(/privy|EmbeddedMount/i);
  });
  it("the Privy variables are read in only the config module, the proxy and the check", () => {
    const readers = src.filter((f) => /PRIVY_APP_SECRET|NEXT_PUBLIC_PRIVY_APP_ID/.test(f.text)).map((f) => f.p).sort();
    expect(readers).toEqual(["src/lib/config-check.ts", "src/lib/embedded/config.ts", "src/lib/env.ts"]);
  });
  it("the guest invoice checkout never touches the embedded signer", () => {
    const guest = read("src/features/payments/guest-invoice-checkout.tsx");
    expect(guest).not.toMatch(/embedded/i);
    const checkout = read("src/features/payments/checkout.tsx");
    expect(checkout).toContain("usesEmbeddedSigner({ guest: Boolean(config.guest) })");
  });
  it("the info and link routes answer disabled or 404 without configuration", () => {
    expect(read("src/app/api/wallet/embedded/info/route.ts")).toContain("if (!cfg.enabled) return json({ enabled: false });");
    expect(read("src/app/api/wallet/embedded/link/route.ts")).toContain("if (!cfg.enabled ||");
  });
  it("the Privy secret never reaches client code", () => {
    for (const f of src.filter((x) => /^\s*["']use client["']/.test(x.text))) expect(f.text, f.p).not.toMatch(/PRIVY_APP_SECRET|appSecret/);
  });
  it("external wallets are not routed through Privy", () => {
    for (const p of ["src/features/wallet/find-signer.ts", "src/features/wallet/wallet-standard.ts"]) expect(read(p), p).not.toMatch(/privy|embedded/i);
  });
});
