import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Openfort's prebuilt wallet UI must stay hidden. Its modal offers Send, Add funds and other actions that Paydeck does not
 * allow (Paydeck builds and submits every transaction itself). Only hooks are used. This scan fails if the button, the modal
 * controls or the funding and send helpers are imported or referenced anywhere in src.
 */
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const src = files("src").map((p) => ({ p: p.replace(/\\/g, "/"), text: readFileSync(p, "utf8") }));

const FORBIDDEN: Array<[string, RegExp]> = [
  ["OpenfortButton", /\bOpenfortButton\b/],
  ["ConnectButton component path", /ConnectButton/],
  ["useUI (opens modal screens)", /\buseUI\b/],
  ["useFunding / useFundingMethods / useOnramp (Add funds)", /\buse(Funding|FundingMethods|Onramp)\b/],
  ["Openfort send or fund screens", /(SOL_SEND|ETH_SEND|SOL_FUND|ETH_FUND|routes\.SEND|routes\.FUND)/],
  ["fee sponsorship (users pay their own fees)", /sponsorFees\s*:\s*(true|\{)/],
  ["automatic recovery", /RecoveryMethod\.AUTOMATIC|createEncryptedSessionEndpoint|getEncryptionSession/],
  ["auto wallet creation after login", /connectOnLogin\s*:\s*true/],
  ["Openfort wallet auth providers or login UI", /\b(useEmailAuth|useEmailOtpAuth|useOAuth|useGuestAuth|usePhoneOtpAuth|useAuthCallback)\b/],
  ["Openfort modal auth provider list", /authProviders\s*:/],
];

/** The embedded signing code never broadcasts. Paydeck's server submits every transaction (the server RPC client is separate). */
const EMBEDDED_FILES = (p: string) => p.startsWith("src/features/embedded/") || p === "src/features/wallet/embedded-signer.ts" || p === "src/lib/wallet/embedded-tx.ts";

describe("Openfort prebuilt UI stays hidden (source scan)", () => {
  for (const [name, re] of FORBIDDEN) {
    it(`no ${name} anywhere in src`, () => {
      const hits = src.filter((f) => re.test(f.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1"))).map((f) => f.p);
      expect(hits).toEqual([]);
    });
  }

  it("the embedded signing code has no broadcast call and no Solana RPC client", () => {
    const hits = src.filter((f) => EMBEDDED_FILES(f.p) && /\b(sendTransaction|signAndSendTransaction|sendAndConfirm|createSolanaRpc|sendRawTransaction)\b/.test(f.text)).map((f) => f.p);
    expect(hits).toEqual([]);
  });

  it("only openfort-host.tsx imports from @openfort/react, and only the allowed hooks and enums", () => {
    const importers = src.filter((f) => /from ["']@openfort\//.test(f.text));
    expect(importers.map((f) => f.p)).toEqual(["src/features/embedded/openfort-host.tsx"]);
    const names = new Set<string>();
    for (const m of importers[0].text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@openfort\/react(?:\/solana)?["']/g)) {
      for (const n of m[1].split(",")) if (n.trim()) names.add(n.trim());
    }
    expect([...names].sort()).toEqual(["ChainTypeEnum", "OpenfortProvider", "RecoveryMethod", "ThirdPartyOAuthProvider", "useSignOut", "useSolanaEmbeddedWallet", "useUser"]);
  });

  it("no JSX in the host renders any Openfort component other than the provider", () => {
    const host = src.find((f) => f.p === "src/features/embedded/openfort-host.tsx")!.text;
    const tags = [...host.matchAll(/<(Openfort[A-Za-z]*)/g)].map((m) => m[1]);
    expect(new Set(tags)).toEqual(new Set(["OpenfortProvider"]));
  });

  it("the host signs with the message bytes and the sign-only calls", () => {
    const host = src.find((f) => f.p === "src/features/embedded/openfort-host.tsx")!.text;
    expect(host).toContain("provider.signTransaction({ messageBytes: plan.messageBytes })");
    expect(host).toContain("provider.signMessage(message)");
    expect(host).toContain("sponsorFees: false");
    expect(host).toContain("connectOnLogin: false");
  });
});
