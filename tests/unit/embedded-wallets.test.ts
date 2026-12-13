import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkConfig, checkEmbeddedWallets } from "@/lib/config-check";
import { clusterFromEnv, DEFAULT_BROWSER_RPC, embeddedConfig, openfortHostsForCsp, parseWalletKind } from "@/lib/embedded/config";
import { classifyEmbeddedError, embeddedErrorMessage, SIGNING_UNAVAILABLE_MESSAGE } from "@/lib/embedded/errors";
import { detectPasskeyRecovery } from "@/lib/embedded/passkey-support";
import { signerKindFor } from "@/lib/embedded/signer-kind";
import { buildCsp } from "@/lib/security/csp";

const PK = "pk_test_8f2a91c4d0b34e7aa1c2";
const SHIELD = "b7c1e2d4-5a6f-4b8c-9d0e-1f2a3b4c5d6e";
const on = { NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: PK, NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY: SHIELD };

describe("embeddedConfig (env gating)", () => {
  it("is off with nothing set", () => {
    expect(embeddedConfig({})).toEqual({ enabled: false });
  });
  it("is off when only one of the two keys is set or a key is implausible", () => {
    expect(embeddedConfig({ NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: PK })).toEqual({ enabled: false });
    expect(embeddedConfig({ NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY: SHIELD })).toEqual({ enabled: false });
    expect(embeddedConfig({ ...on, NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: "sk_test_secretsecretsecret" })).toEqual({ enabled: false });
    expect(embeddedConfig({ ...on, NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY: "a b" })).toEqual({ enabled: false });
    expect(embeddedConfig({ ...on, NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: "  " })).toEqual({ enabled: false });
  });
  it("is on with both keys and uses the public default RPC for the cluster", () => {
    expect(embeddedConfig(on)).toEqual({
      enabled: true,
      publishableKey: PK,
      shieldPublishableKey: SHIELD,
      cluster: "mainnet-beta",
      browserRpcUrl: DEFAULT_BROWSER_RPC["mainnet-beta"],
    });
    expect(embeddedConfig({ ...on, NEXT_PUBLIC_SOLANA_NETWORK: "devnet" })).toMatchObject({ cluster: "devnet", browserRpcUrl: DEFAULT_BROWSER_RPC.devnet });
  });
  it("the cluster is devnet only for the exact value devnet", () => {
    for (const v of [undefined, "", "mainnet-beta", "Devnet", "testnet"]) expect(clusterFromEnv({ NEXT_PUBLIC_SOLANA_NETWORK: v })).toBe("mainnet-beta");
    expect(clusterFromEnv({ NEXT_PUBLIC_SOLANA_NETWORK: "devnet" })).toBe("devnet");
  });
  it("accepts only a public https RPC override without credentials, query or fragment", () => {
    const ok = embeddedConfig({ ...on, NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: "https://rpc.example.com/path/" });
    expect(ok).toMatchObject({ browserRpcUrl: "https://rpc.example.com/path" });
    for (const bad of ["http://rpc.example.com", "https://u:p@rpc.example.com", "https://rpc.example.com/?api-key=abc", "https://rpc.example.com/#x", "not a url"]) {
      expect(embeddedConfig({ ...on, NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: bad })).toMatchObject({ browserRpcUrl: DEFAULT_BROWSER_RPC["mainnet-beta"] });
    }
  });
  it("never takes the browser RPC from the server SOLANA_RPC_URL", () => {
    const cfg = embeddedConfig({ ...on, SOLANA_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=SECRET" });
    expect(JSON.stringify(cfg)).not.toContain("SECRET");
    expect(JSON.stringify(cfg)).not.toContain("helius");
  });
});

describe("config check", () => {
  it("never fails the check when Openfort is unset and the group is optional", () => {
    const g = checkEmbeddedWallets({});
    expect(g.ok).toBe(true);
    expect(g.vars.every((v) => !v.required)).toBe(true);
    expect(checkConfig({}).some((x) => x.group === "Embedded wallets (Openfort)")).toBe(true);
  });
  it("notes a half configuration and keeps values out of messages", () => {
    const g = checkEmbeddedWallets({ NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: PK });
    expect(g.notes.join(" ")).toMatch(/stay OFF/);
    expect(JSON.stringify(g)).not.toContain(PK);
  });
  it("flags a secret key, a non https RPC and a server RPC reused as the browser RPC", () => {
    expect(checkEmbeddedWallets({ ...on, NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: "sk_test_abcdefghijkl" }).ok).toBe(false);
    expect(checkEmbeddedWallets({ ...on, NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: "http://x.example" }).ok).toBe(false);
    expect(checkEmbeddedWallets({ ...on, NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: "https://x.example/?k=1" }).ok).toBe(false);
    expect(checkEmbeddedWallets({ ...on, NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: "https://x.example", SOLANA_RPC_URL: "https://x.example" }).ok).toBe(false);
    expect(checkEmbeddedWallets({ ...on, NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: "https://x.example" }).ok).toBe(true);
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
  const base = { nonce: "n", supabaseUrl: "https://x.supabase.co", isDev: false };
  const off = buildCsp(base);
  const enabled = buildCsp({ ...base, openfort: { browserRpcUrl: DEFAULT_BROWSER_RPC["mainnet-beta"], cluster: "mainnet-beta" } });
  it("has no Openfort host and no frame-src when disabled", () => {
    expect(off).not.toMatch(/openfort/);
    expect(off).not.toContain("frame-src");
    expect(off).not.toContain("child-src");
  });
  it("adds the hosts Openfort documents when enabled", () => {
    expect(enabled).toContain("frame-src https://embed.openfort.io");
    expect(enabled).toContain("child-src https://embed.openfort.io");
    for (const h of ["https://api.openfort.io", "https://embed.openfort.io", "https://shield.openfort.io", "https://api.mainnet-beta.solana.com"]) {
      expect(enabled).toMatch(new RegExp(`connect-src [^;]*${h.replace(/[.]/g, "\\.")}`));
    }
  });
  it("uses the devnet RPC host in devnet mode and a custom RPC when configured", () => {
    expect(buildCsp({ ...base, openfort: { browserRpcUrl: DEFAULT_BROWSER_RPC.devnet, cluster: "devnet" } })).toMatch(/connect-src [^;]*https:\/\/api\.devnet\.solana\.com/);
    expect(openfortHostsForCsp("https://rpc.example.com/x").connect).toContain("https://rpc.example.com");
    // An unusable value falls back to the default instead of widening the policy.
    expect(openfortHostsForCsp("http://evil.example").connect).not.toContain("http://evil.example");
  });
  it("does not loosen scripts or framing of Paydeck itself and changes nothing else", () => {
    expect(enabled).toContain("script-src 'self' 'nonce-n' 'strict-dynamic';");
    expect(enabled).toContain("frame-ancestors 'none'");
    expect(enabled).not.toContain("unsafe-eval");
    const strip = (s: string) => s.split("; ").filter((d) => !/^(connect-src|frame-src|child-src)/.test(d)).join("; ");
    expect(strip(enabled)).toBe(strip(off));
  });
});

describe("Openfort errors", () => {
  it("a 402 or 429 anywhere in the error chain is a quota stop with the one clear message", () => {
    expect(classifyEmbeddedError({ status: 402 })).toBe("quota");
    expect(classifyEmbeddedError({ statusCode: 429 })).toBe("quota");
    expect(classifyEmbeddedError({ message: "x", cause: { cause: { status: 402 } } })).toBe("quota");
    expect(classifyEmbeddedError(new Error("Request failed with status 402 Payment Required"))).toBe("quota");
    expect(classifyEmbeddedError({ shortMessage: "Too many requests" })).toBe("quota");
    expect(embeddedErrorMessage({ status: 402 }, "fallback")).toBe(SIGNING_UNAVAILABLE_MESSAGE);
    expect(SIGNING_UNAVAILABLE_MESSAGE).toBe("Paydeck wallet signing is unavailable right now. Try again later.");
  });
  it("recognises passkey unsupported and cancelled, and leaves other errors alone", () => {
    expect(classifyEmbeddedError({ name: "PasskeyPRFNotSupportedError" })).toBe("passkey_unsupported");
    expect(classifyEmbeddedError({ error: "passkey_prf_not_supported" })).toBe("passkey_unsupported");
    expect(classifyEmbeddedError({ name: "PasskeyUserCancelledError" })).toBe("passkey_cancelled");
    expect(classifyEmbeddedError(new Error("boom"))).toBe("unknown");
    expect(classifyEmbeddedError(null)).toBe("unknown");
    expect(embeddedErrorMessage(new Error("boom"), "fallback")).toBe("boom");
    expect(embeddedErrorMessage(new Error("x".repeat(500)), "fallback")).toBe("fallback");
  });
  it("a cyclic cause chain terminates", () => {
    const a: Record<string, unknown> = { message: "a" };
    a.cause = a;
    expect(classifyEmbeddedError(a)).toBe("unknown");
  });
});

describe("passkey recovery detection", () => {
  it("no WebAuthn means unsupported", async () => {
    expect(await detectPasskeyRecovery({})).toBe("unsupported");
  });
  it("uses the PRF client capability when the browser reports it", async () => {
    const caps = (c: Record<string, boolean>) => ({ PublicKeyCredential: { getClientCapabilities: async () => c } });
    expect(await detectPasskeyRecovery(caps({ "extension:prf": false }))).toBe("unsupported");
    expect(await detectPasskeyRecovery(caps({ "extension:prf": true }))).toBe("supported");
    expect(await detectPasskeyRecovery(caps({}))).toBe("unknown");
  });
  it("a browser that cannot answer is unknown, so passkey is tried and a PRF error falls back to a password", async () => {
    expect(await detectPasskeyRecovery({ PublicKeyCredential: {} })).toBe("unknown");
    expect(
      await detectPasskeyRecovery({
        PublicKeyCredential: {
          getClientCapabilities: async () => {
            throw new Error("nope");
          },
        },
      }),
    ).toBe("unknown");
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

describe("Openfort is lazy and inert when disabled (source scan)", () => {
  it("only the lazily loaded host imports Openfort", () => {
    const importers = src.filter((f) => /from ["']@openfort\//.test(f.text)).map((f) => f.p);
    expect(importers).toEqual(["src/features/embedded/openfort-host.tsx"]);
  });
  it("the host is reached only through a dynamic, client only import", () => {
    const mount = read("src/features/embedded/embedded-mount.tsx");
    expect(mount).toMatch(/dynamic\(\(\) => import\("\.\/openfort-host"\), \{ ssr: false \}\)/);
    const hostImporters = src.filter((f) => /(?:from|import\()\s*["'][^"']*openfort-host["']/.test(f.text) && f.p !== "src/features/embedded/openfort-host.tsx").map((f) => f.p);
    expect(hostImporters).toEqual(["src/features/embedded/embedded-mount.tsx"]);
  });
  it("the mount renders nothing unless the server says enabled, and only loads for an embedded wallet or a person creating one", () => {
    const mount = read("src/features/embedded/embedded-mount.tsx");
    expect(mount).toContain('const wanted = info.enabled && (creating || info.kind === "embedded");');
    expect(mount).toContain("if (!info.enabled || !wanted || owner !== id) return null;");
  });
  it("no layout or shared provider mounts Openfort", () => {
    for (const f of src.filter((x) => /(layout|providers?)\.tsx$/.test(x.p))) expect(f.text, f.p).not.toMatch(/openfort|EmbeddedMount/i);
  });
  it("the Openfort variables are read in only the config module, the config check and env", () => {
    const readers = src.filter((f) => /NEXT_PUBLIC_OPENFORT_/.test(f.text)).map((f) => f.p).sort();
    expect(readers).toEqual(["src/lib/config-check.ts", "src/lib/embedded/config.ts", "src/lib/env.ts"]);
  });
  it("the guest invoice checkout never touches the embedded signer", () => {
    expect(read("src/features/payments/guest-invoice-checkout.tsx")).not.toMatch(/embedded/i);
  });
  it("every payment flow signs through the one Checkout path: embedded only for members, then the same execute endpoint", () => {
    const checkout = read("src/features/payments/checkout.tsx");
    expect(checkout).toContain("usesEmbeddedSigner({ guest: Boolean(config.guest) })");
    expect(checkout.indexOf("signOrderWithEmbedded(order.payerWallet, order.transaction)")).toBeGreaterThan(0);
    expect(checkout.indexOf("signOrderWithEmbedded")).toBeLessThan(checkout.indexOf('"/api/payments/execute"'));
    // normal pay, address pay, Send as is and transfer requests all render Checkout; none of them signs on its own
    for (const p of ["src/features/payments/pay-form.tsx", "src/features/payments/invoice-checkout.tsx"]) {
      expect(read(p), p).not.toMatch(/signOrderTransaction|signOrderWithEmbedded|\/api\/payments\/execute/);
    }
  });
  it("the info and link routes answer disabled or 404 without configuration", () => {
    expect(read("src/app/api/wallet/embedded/info/route.ts")).toContain("if (!cfg.enabled) return json({ enabled: false });");
    expect(read("src/app/api/wallet/embedded/link/route.ts")).toContain("if (!cfg.enabled ||");
  });
  it("external wallets are not routed through Openfort", () => {
    for (const p of ["src/features/wallet/find-signer.ts", "src/features/wallet/wallet-standard.ts"]) expect(read(p), p).not.toMatch(/openfort|embedded/i);
  });
  it("Paydeck needs no Openfort secret and never sends the Supabase token anywhere but Openfort's SDK callback", () => {
    for (const f of src) expect(f.text, f.p).not.toMatch(/OPENFORT_SECRET|sk_(test|live)_/);
    const hostText = read("src/features/embedded/openfort-host.tsx");
    expect(hostText).toContain("ThirdPartyOAuthProvider.SUPABASE");
    expect(hostText).toContain("session?.access_token");
  });
});
