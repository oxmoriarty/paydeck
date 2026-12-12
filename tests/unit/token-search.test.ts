import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient, CoinGeckoError } from "@/lib/market/coingecko-client";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import { PortfolioService, ProviderUnavailableError } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { candidatesFromPools, marketIneligibility, normalizeSearchQuery, rankResults, SEARCH_RESULT_CAP } from "@/lib/market/token-search";
import { INSUFFICIENT_BALANCE_TEXT, rowState } from "@/lib/payments/token-row-state";
import { POLICIES } from "@/lib/security/rate-limit";
import { TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { acct, OWNER, ratesFixture, USDC } from "../fixtures/portfolio";

const NOW = 1_800_000_000_000;
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

/** A search pool containing `mint` against USDC (the quote side, which never matches the queries below). */
const sp = (mint: string, over: { reserve?: string; volume?: string; price?: string } = {}) =>
  pool({ address: `P${mint.slice(0, 6)}${over.reserve ?? ""}`, mint, price: over.price ?? "2", reserve: over.reserve ?? "300000", volume: over.volume ?? "90000" });
const tok = (mint: string, symbol: string, name: string, over: Record<string, unknown> = {}) => token(mint, { symbol, name, decimals: 6, coingecko_coin_id: `cg-${symbol}`, ...over });
const usdcTok = token(USDC, { symbol: "USDC", name: "Dollar Stable", decimals: 6, coingecko_coin_id: "usd-coin" });

describe("normalizeSearchQuery", () => {
  it("trims, collapses spaces and enforces 2 to 64 characters", () => {
    expect(normalizeSearchQuery("  usd   coin ")).toEqual({ ok: true, query: "usd coin" });
    expect(normalizeSearchQuery("a").ok).toBe(false);
    expect(normalizeSearchQuery("   ").ok).toBe(false);
    expect(normalizeSearchQuery("a".repeat(64)).ok).toBe(true);
    expect(normalizeSearchQuery("a".repeat(65)).ok).toBe(false);
  });
  it("allows ordinary token names and rejects control and markup characters", () => {
    expect(normalizeSearchQuery("$WIF").ok).toBe(true);
    expect(normalizeSearchQuery("Wrapped-SOL").ok).toBe(true);
    for (const bad of ["a<script>", "x\u0000y", "a/b", "a;b", "a\nb?", "q=1&x=%"]) expect(normalizeSearchQuery(bad).ok, bad).toBe(false);
  });
});

describe("candidatesFromPools", () => {
  it("maps matching tokens to full mints, drops the quote side, dedupes and ranks by liquidity", () => {
    const res = poolsResponse(
      [sp(BONK, { reserve: "100000" }), sp(BONK, { reserve: "900000", volume: "70000" }), sp(JUP, { reserve: "500000" }), sp(WIF, { reserve: "800000" })],
      [tok(BONK, "BONK", "Bonk"), tok(JUP, "JUP", "Jupiter"), tok(WIF, "WIF", "dogwifhat"), usdcTok],
    );
    const bonk = candidatesFromPools(res, "bonk");
    expect(bonk.map((c) => c.mint)).toEqual([BONK]);
    expect(bonk[0].liquidityUsd).toBe(parseDecimal("900000"));
    expect(bonk[0].volume24hUsd).toBe(parseDecimal("70000"));
    // The quote token is kept only when it matches the query itself.
    expect(candidatesFromPools(res, "stable").map((c) => c.mint)).toEqual([USDC]);
  });
  it("puts an exact symbol match first", () => {
    const res = poolsResponse([sp(BONK, { reserve: "900000" }), sp(WIF, { reserve: "100000" })], [tok(BONK, "BONKERS", "Bonk Ers"), tok(WIF, "BONK", "Other Bonk"), usdcTok]);
    expect(candidatesFromPools(res, "bonk").map((c) => c.mint)).toEqual([WIF, BONK]);
  });
  it("ignores non-Solana ids and tokens whose address does not match the id", () => {
    const res = poolsResponse([sp(BONK)], [tok(BONK, "BONK", "Bonk", { address: JUP }), usdcTok]);
    expect(candidatesFromPools(res, "bonk")).toEqual([]);
  });
});

describe("rankResults", () => {
  it("lists held first, keeps CoinGecko order inside each group and caps", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({ id: i, held: i === 12 || i === 14 }));
    const out = rankResults(rows);
    expect(out.length).toBe(SEARCH_RESULT_CAP);
    expect(out.slice(0, 4).map((r) => r.id)).toEqual([12, 14, 0, 1]);
  });
});

describe("marketIneligibility", () => {
  it("flags thin liquidity and volume and passes deep markets", () => {
    expect(marketIneligibility(decimal(10), decimal(90_000))?.code).toBe("LIQUIDITY_BELOW_MIN");
    expect(marketIneligibility(decimal(900_000), decimal(5))?.code).toBe("VOLUME_BELOW_MIN");
    expect(marketIneligibility(null, decimal(90_000))?.code).toBe("LIQUIDITY_BELOW_MIN");
    expect(marketIneligibility(decimal(900_000), decimal(90_000))).toBeNull();
  });
});

describe("rowState", () => {
  // Price 1 USD, 6 decimals. Owed 6 USDC needs about 6 tokens (plus the suggestion buffer).
  const base = { held: true, decimals: 6, priceUsd: "1", serverReason: null };
  const owed = "6000000";
  it("is inactive with no message when the token is not held", () => {
    expect(rowState({ ...base, held: false, spendableBaseUnits: "0" }, owed)).toEqual({ selectable: false, reason: null });
  });
  it("is inactive with the balance reason when the balance is below the payment", () => {
    expect(rowState({ ...base, spendableBaseUnits: "2000000" }, owed)).toEqual({ selectable: false, reason: INSUFFICIENT_BALANCE_TEXT });
    expect(INSUFFICIENT_BALANCE_TEXT).toBe("Balance is not enough for this payment.");
  });
  it("is selectable when the balance covers the payment, or when no amount is known", () => {
    expect(rowState({ ...base, spendableBaseUnits: "100000000" }, owed)).toEqual({ selectable: true, reason: null });
    expect(rowState({ ...base, spendableBaseUnits: "1" })).toEqual({ selectable: true, reason: null });
  });
  it("server reasons keep a row inactive even with enough balance", () => {
    expect(rowState({ ...base, spendableBaseUnits: "100000000", serverReason: "Frozen." }, owed)).toEqual({ selectable: false, reason: "Frozen." });
  });
});

describe("CoinGeckoClient.searchPools", () => {
  it("calls the Solana pool search with the pro key and parses pools and included tokens", async () => {
    const body = poolsResponse([sp(BONK)], [tok(BONK, "BONK", "Bonk"), usdcTok]);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const client = new CoinGeckoClient({ apiKey: "k", baseUrl: "https://pro-api.coingecko.com/api/v3" }, { fetch: fetchMock as never });
    const res = await client.searchPools("bonk");
    expect(res.data).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe("/api/v3/onchain/search/pools");
    expect(url.searchParams.get("query")).toBe("bonk");
    expect(url.searchParams.get("network")).toBe("solana");
    expect(url.searchParams.get("include")).toBe("base_token,quote_token");
    expect((init.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe("k");
  });
  it("rejects a malformed body", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 }));
    const client = new CoinGeckoClient({ apiKey: "k", baseUrl: "https://pro-api.coingecko.com/api/v3" }, { fetch: fetchMock as never });
    await expect(client.searchPools("bonk")).rejects.toMatchObject({ code: "malformed" });
  });
});

function setup(opts: { accounts?: ReturnType<typeof acct>[]; reserves?: Record<string, string>; frozenAccounts?: boolean; searchFails?: boolean } = {}) {
  const prices: Record<string, string> = { [BONK]: "2", [JUP]: "1", [WIF]: "0.0001" };
  const metas = [tok(BONK, "BONK", "Bonk Coin"), tok(JUP, "JUP", "Jupiter Coin"), tok(WIF, "WIF", "dogwifhat Coin")];
  const searchPools = vi.fn(async () => {
    if (opts.searchFails) throw new CoinGeckoError("unavailable");
    return poolsResponse([sp(BONK, { reserve: "300000" }), sp(JUP, { reserve: "800000" }), sp(WIF, { reserve: "400000" })], [...metas, usdcTok]);
  });
  const client = {
    tokenPools: vi.fn(async () => poolsResponse([])),
    exchangeRates: vi.fn(async () => ratesFixture),
    searchPools,
    tokenPrices: vi.fn(async (mints: string[]) => ({
      prices: Object.fromEntries(mints.filter((m) => prices[m]).map((m) => [m, prices[m]])),
      reserves: Object.fromEntries(mints.map((m) => [m, opts.reserves?.[m] ?? "300000"])),
    })),
    tokensMulti: vi.fn(async (mints: string[]) => mints.map((m) => metas.find((t) => t.attributes.address === m)!.attributes)),
  };
  const fetchMints = vi.fn(async (mints: string[]) => mints.map(() => mintAccount(TOKEN_PROGRAM, undefined, 6)));
  const market = new MarketService({ client: client as never, fetchMints: fetchMints as never, now: () => NOW });
  const svc = new PortfolioService({ market, fetchTokenAccounts: (async () => opts.accounts ?? []) as never, now: () => NOW });
  return { svc, client, fetchMints };
}

describe("PortfolioService.searchTokens", () => {
  it("returns tokens the wallet does not hold with price, zero balance and zero value in the preferred currency", async () => {
    const { svc } = setup();
    const res = await svc.searchTokens(OWNER, "bonk", "NGN");
    const bonk = res.results.find((r) => r.mint === BONK)!;
    expect(bonk).toMatchObject({ held: false, spendableBaseUnits: "0", spendableText: "0", symbol: "BONK", name: "Bonk Coin", fiatText: "\u20a60.00", priceText: "\u20a63,000.00", serverReasonCode: null });
  });
  it("lists held tokens first with their real balance and value, then the rest by liquidity", async () => {
    const { svc } = setup({ accounts: [acct(WIF, 6_000_000n)] });
    const res = await svc.searchTokens(OWNER, "coin", "NGN");
    expect(res.results.map((r) => r.mint)).toEqual([WIF, JUP, BONK]);
    expect(res.results[0]).toMatchObject({ mint: WIF, held: true, spendableText: "6", fiatText: "\u20a60.90" });
  });
  it("a held balance below the payment is a disabled row with real figures", async () => {
    const { svc } = setup({ accounts: [acct(JUP, 2_000_000n)] });
    const row = (await svc.searchTokens(OWNER, "jupiter", "USD")).results[0];
    expect(row).toMatchObject({ mint: JUP, held: true, spendableText: "2", fiatText: "$2.00" });
    expect(rowState(row, "6000000")).toEqual({ selectable: false, reason: INSUFFICIENT_BALANCE_TEXT });
  });
  it("marks thin liquidity as inactive with a reason, and keeps the row", async () => {
    const { svc } = setup({ reserves: { [BONK]: "100" } });
    const row = (await svc.searchTokens(OWNER, "bonk", "USD")).results[0];
    expect(row.serverReasonCode).toBe("LIQUIDITY_BELOW_MIN");
    expect(rowState(row).selectable).toBe(false);
  });
  it("marks frozen only holdings inactive", async () => {
    const { svc } = setup({ accounts: [acct(BONK, 5_000_000n, { state: "frozen" })] });
    const row = (await svc.searchTokens(OWNER, "bonk", "USD")).results[0];
    expect(row).toMatchObject({ held: false, frozenText: "5", serverReasonCode: "ACCOUNT_FROZEN" });
  });
  it("rejects invalid text without calling any provider", async () => {
    const { svc, client, fetchMints } = setup();
    const res = await svc.searchTokens(OWNER, "a", "USD");
    expect(res.results).toEqual([]);
    expect(res.notice).toMatch(/2 to 64/);
    expect(client.searchPools).not.toHaveBeenCalled();
    expect(fetchMints).not.toHaveBeenCalled();
  });
  it("maps a CoinGecko search failure to a provider error", async () => {
    const { svc } = setup({ searchFails: true });
    await expect(svc.searchTokens(OWNER, "bonk", "USD")).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
  it("a mint address still works and shows an unheld token as a zero balance row", async () => {
    const { svc, client } = setup();
    client.tokenPools.mockResolvedValue(poolsResponse([pool({ address: "PoolB", mint: BONK, price: "2", reserve: "300000", volume: "90000" })], [tok(BONK, "BONK", "Bonk"), usdcTok]));
    const res = await svc.searchTokens(OWNER, BONK, "USD");
    expect(res.kind).toBe("address");
    expect(res.results[0]).toMatchObject({ mint: BONK, held: false, spendableText: "0", priceText: "$2.00", serverReasonCode: null });
    expect(client.searchPools).not.toHaveBeenCalled();
  });
  it("an address with no CoinGecko market gives a notice instead of a row", async () => {
    const { svc } = setup();
    const res = await svc.searchTokens(OWNER, BONK, "USD");
    expect(res.results).toEqual([]);
    expect(res.notice).toMatch(/no market data/);
  });
});

describe("route, policies and UI source", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("has a per user and a per client address limit", () => {
    expect(POLICIES.tokenSearch.max).toBeGreaterThan(0);
    expect(POLICIES.tokenSearchIp.name).toBe("token-search-ip");
    const route = read("src/app/api/tokens/search/route.ts");
    expect(route).toContain("POLICIES.tokenSearch,");
    expect(route).toContain("POLICIES.tokenSearchIp");
    expect(route).toContain("trustedClientIp");
    expect(route).toContain("sameOrigin");
  });
  it("selector debounces, aborts, shows inactive rows and no longer has the old message", () => {
    const ui = read("src/features/tokens/token-selector.tsx");
    expect(ui).not.toContain("does not hold this token");
    expect(ui).toContain("SEARCH_DEBOUNCE_MS");
    expect(ui).toContain("AbortController");
    expect(ui).toContain("aria-disabled");
    expect(ui).toContain("Price {t.priceText}");
  });
});
