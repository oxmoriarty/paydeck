import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { safeTokenImageUrl, TOKEN_IMAGE_HOSTS } from "@/lib/market/token-image";
import { buildCsp } from "@/lib/security/csp";

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const src = files("src").map((p) => ({ p, text: readFileSync(p, "utf8") }));
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const code = src.map((f) => ({ p: f.p, text: strip(f.text) }));

describe("provider boundaries (source scan)", () => {
  it("only the Jupiter adapter and its callers talk to Jupiter hosts", () => {
    const bad = code.filter((f) => /\b(?:api|lite-api|price|tokens|quote-api)\.jup\.ag/.test(f.text) && !f.p.startsWith("src/lib/jupiter/")).map((f) => f.p);
    expect(bad).toEqual([]);
  });

  it("Jupiter is not imported by market data, token discovery, portfolio or RPC modules", () => {
    const mustNot = code.filter((f) => /^src\/lib\/(market|solana)\//.test(f.p) && /from ["'][^"']*jupiter/.test(f.text));
    expect(mustNot.map((f) => f.p)).toEqual([]);
    const routes = code.filter((f) => /^src\/app\/api\/tokens\/(route|search\/route)\.ts$/.test(f.p) && /jupiter/i.test(f.text));
    expect(routes.map((f) => f.p)).toEqual([]);
  });

  it("Jupiter client has no price, token search or metadata endpoints", () => {
    const text = code.find((f) => f.p === "src/lib/jupiter/client.ts")!.text;
    expect(text).not.toMatch(/\/price|\/tokens\/v|token-?search|\/metadata/i);
  });

  it("Solana RPC modules never reach CoinGecko or market data methods", () => {
    const rpc = code.filter((f) => /^src\/lib\/solana\//.test(f.p));
    expect(rpc.length).toBeGreaterThan(3);
    for (const f of rpc) expect(f.text, f.p).not.toMatch(/coingecko|priceUsd|reserve_in_usd/i);
  });

  it("CoinGecko is only used by the market adapter and server composition", () => {
    const bad = code
      .filter((f) => /api\.coingecko\.com|pro-api\.coingecko\.com/.test(f.text) && f.p !== "src/lib/config-check.ts" && !f.p.startsWith("src/lib/market/"))
      .map((f) => f.p);
    expect(bad).toEqual([]);
  });

  it("the portfolio and search code reads balances from RPC and prices from CoinGecko only", () => {
    const text = code.find((f) => f.p === "src/lib/market/portfolio.ts")!.text;
    expect(text).not.toMatch(/jupiter|fetch\(/i);
  });
});

describe("token logos", () => {
  it("accepts only https CoinGecko hosts and the CSP allows exactly those", () => {
    for (const h of TOKEN_IMAGE_HOSTS) expect(safeTokenImageUrl(`https://${h}/a.png`)).toBe(`https://${h}/a.png`);
    expect(safeTokenImageUrl("http://assets.coingecko.com/a.png")).toBeNull();
    expect(safeTokenImageUrl("https://assets.coingecko.com.evil.test/a.png")).toBeNull();
    expect(safeTokenImageUrl("https://user:pw@assets.coingecko.com/a.png")).toBeNull();
    expect(safeTokenImageUrl("javascript:alert(1)")).toBeNull();
    expect(safeTokenImageUrl(null)).toBeNull();
    const csp = buildCsp({ nonce: "n", isDev: false });
    const img = csp.split("; ").find((d) => d.startsWith("img-src"))!;
    for (const h of TOKEN_IMAGE_HOSTS) expect(img).toContain(`https://${h}`);
    expect(img).not.toContain("*");
  });
});
