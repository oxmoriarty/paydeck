import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient, includedTokens } from "@/lib/market/coingecko-client";
import { parseChangePct } from "@/lib/market/change";
import { formatDecimal } from "@/lib/market/decimal";
import { PortfolioService } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { buildSnapshot } from "@/lib/market/snapshot";
import { TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { changeView, filterTokens, weightedChange, wantsOtherTokens } from "@/features/tokens/list-logic";
import { pageTitle } from "@/features/shell/nav";
import { mintAccount } from "../fixtures/market";
import { acct, marketFor, OWNER, ratesFixture, USDC, USDT, WSOL } from "../fixtures/portfolio";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const NOW = 1_800_000_000_000;
const cfg = { apiKey: "k", baseUrl: "https://pro-api.coingecko.com/api/v3" };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("CoinGecko 24 hour change", () => {
  it("asks for include_24hr_price_change in the same price call and reads h24_price_change_percentage", async () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const f = vi.fn(async (_u: URL) =>
      json({ data: { attributes: { token_prices: { [USDC]: "1", [USDT]: "1" }, total_reserve_in_usd: {}, h24_price_change_percentage: { [USDC]: "-1.8867250098940773" } } } }),
    );
    const res = await new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch }).tokenPrices([USDC, USDT]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0].searchParams.get("include_24hr_price_change")).toBe("true");
    expect(res.changes).toEqual({ [USDC]: "-1.8867250098940773" });
    expect(res.changes?.[USDT]).toBeUndefined();
  });

  it("is empty when CoinGecko sends no change field", async () => {
    const f = vi.fn(async () => json({ data: { attributes: { token_prices: { [USDC]: "1" } } } }));
    const res = await new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch }).tokenPrices([USDC]);
    expect(res.changes).toEqual({});
  });

  it("parses signed percent text and rejects anything else", () => {
    expect(parseChangePct("-1.8867250098940773")).toBe(-1.89);
    expect(parseChangePct("0.164")).toBe(0.16);
    expect(parseChangePct("-0.001")).toBe(0);
    for (const bad of [null, undefined, "", "abc", "1e5", "NaN"]) expect(parseChangePct(bad)).toBeNull();
  });

  function setup(changes: Record<string, string> | undefined) {
    const client = {
      tokenPools: vi.fn(async (m: string) => marketFor(m)),
      exchangeRates: vi.fn(async () => ratesFixture),
      tokenPrices: vi.fn(async (mints: string[]) => {
        const prices: Record<string, string> = {};
        const reserves: Record<string, string> = {};
        for (const m of mints) {
          const snap = buildSnapshot(m, marketFor(m), NOW, "fixture");
          prices[m] = formatDecimal(snap.priceUsd ?? 0n, 12);
          reserves[m] = formatDecimal(snap.liquidityUsd ?? 0n, 6);
        }
        return { prices, reserves, ...(changes ? { changes } : {}) };
      }),
      tokensMulti: vi.fn(async (mints: string[]) => mints.map((m) => includedTokens(marketFor(m)).get(`solana_${m}`)![0])),
    };
    const fetchMints = vi.fn(async (mints: string[]) => mints.map((m) => mintAccount(TOKEN_PROGRAM, undefined, m === WSOL ? 9 : 6)));
    const market = new MarketService({ client: client as never, fetchMints: fetchMints as never, now: () => NOW });
    return new PortfolioService({ market, fetchTokenAccounts: (async () => [acct(USDC, 5_000_000n), acct(USDT, 3_000_000n)]) as never, now: () => NOW });
  }

  it("puts the change on a portfolio row, and leaves it out when CoinGecko sent none for that token", async () => {
    const p = await setup({ [USDC]: "0.164" }).portfolio(OWNER, "USD");
    const usdc = p.tokens.find((t) => t.mint === USDC)!;
    const usdt = p.tokens.find((t) => t.mint === USDT)!;
    expect(usdc.change24hPct).toBe(0.16);
    expect("change24hPct" in usdt).toBe(false);
    expect(usdc.priceText).toMatch(/^\$/);
  });

  it("has no change on any row when the response has no change field", async () => {
    const p = await setup(undefined).portfolio(OWNER, "USD");
    expect(p.tokens.length).toBeGreaterThan(0);
    for (const t of p.tokens) expect("change24hPct" in t).toBe(false);
  });
});

describe("weightedChange", () => {
  it("weights each token's change by its value", () => {
    // 100 up 10% (was 90.909...) and 100 down 10% (was 111.111...): before 202.02, now 200.
    expect(weightedChange([{ fiatValue: "100", change24hPct: 10 }, { fiatValue: "100", change24hPct: -10 }])).toBe(-1);
    expect(weightedChange([{ fiatValue: "50.5", change24hPct: 2 }])).toBe(2);
  });
  it("is null unless every row has a change and a value", () => {
    expect(weightedChange([{ fiatValue: "100", change24hPct: 1 }, { fiatValue: "100" }])).toBeNull();
    expect(weightedChange([{ fiatValue: "100", change24hPct: 1 }, { change24hPct: 1 }])).toBeNull();
    expect(weightedChange([])).toBeNull();
    expect(weightedChange([{ fiatValue: "1", change24hPct: -100 }])).toBeNull();
  });
});

describe("changeView", () => {
  it("gives direction, text and spoken form", () => {
    expect(changeView(0.16)).toEqual({ text: "0.16%", direction: "up", label: "up 0.16 percent" });
    expect(changeView(-2.5)).toEqual({ text: "2.50%", direction: "down", label: "down 2.50 percent" });
    expect(changeView(0)?.direction).toBe("flat");
    expect(changeView(undefined)).toBeNull();
    expect(changeView(null)).toBeNull();
  });
});

describe("search filter", () => {
  const rows = [
    { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana" },
    { mint: USDC, symbol: "USDC", name: "USD Coin" },
    { mint: USDT, symbol: null, name: null },
  ];
  it("matches name or symbol, case insensitive, and the exact mint", () => {
    expect(filterTokens(rows, "sol").map((r) => r.symbol)).toEqual(["SOL"]);
    expect(filterTokens(rows, " USD ").map((r) => r.symbol)).toEqual(["USDC"]);
    expect(filterTokens(rows, "coin")).toHaveLength(1);
    expect(filterTokens(rows, USDT)).toHaveLength(1);
    expect(filterTokens(rows, "")).toHaveLength(3);
    expect(filterTokens(rows, "zzz")).toHaveLength(0);
  });
  it("looks for other tokens only when the list has no match and the query has 2 or more characters", () => {
    expect(wantsOtherTokens(0, "bo")).toBe(true);
    expect(wantsOtherTokens(0, "b")).toBe(false);
    expect(wantsOtherTokens(0, "")).toBe(false);
    expect(wantsOtherTokens(1, "bonk")).toBe(false);
    expect(wantsOtherTokens(0, USDC)).toBe(true);
  });
});

describe("Tokens page source", () => {
  const list = read("src/features/tokens/token-list.tsx");
  const page = read("src/app/app/tokens/page.tsx");
  it("shows the Pay and Receive actions, Deposit only when Home does", () => {
    expect(list).toContain('href="/app/pay"');
    expect(list).toContain('href="/app/receive"');
    expect(list).toMatch(/deposit &&/);
    expect(page).toMatch(/embeddedWalletsConfig\(\)\.enabled && .*=== "embedded"/);
  });
  it("has a back arrow to Home on phones and the Tokens title", () => {
    expect(list).toMatch(/href="\/app"[^>]*aria-label="Back to Home"/);
    expect(list).toContain("md:hidden");
    expect(list).toContain(">Tokens</p>");
    expect(pageTitle("/app/tokens")).toBe("Tokens");
    expect(pageTitle("/app")).toBe("Home");
    expect(pageTitle("/app/pay")).toBe("");
  });
  it("is a real table on desktop with headers, and a list on phones", () => {
    expect(list).toMatch(/<th scope="col"[^>]*>\s*Name/);
    expect(list).toContain("Price / 24h");
    expect(list).toContain("Balance");
    expect(list).toContain('className="mt-3 divide-y divide-border md:hidden"');
  });
  it("falls back to the CoinGecko search under Other tokens, with inactive rows", () => {
    expect(list).toContain("/api/tokens/search");
    expect(list).toContain("Other tokens");
    expect(list).toContain('aria-disabled="true"');
    expect(list).toContain("TokenPageLink");
    expect(list).toContain("Show {hiddenCount} more");
    expect(list).toContain("No tokens yet.");
    expect(list).toContain("Try again");
  });
  it("adds nothing Paydeck lacks and uses no other data provider", () => {
    const all = `${list}\n${page}`;
    for (const word of [/\bSwap\b/, /\bStake\b/, /\bEarn\b/, /Solflare/i, /bell/i, /Sliders/, /jup(iter)?\b/i, /Bell/]) expect(all).not.toMatch(word);
    expect(all).not.toContain("\u2014");
  });
});
