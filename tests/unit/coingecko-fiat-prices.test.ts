import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient } from "@/lib/market/coingecko-client";
import { tokenPriceIn, usdRatesFrom } from "@/lib/market/fx";
import { parseDecimal } from "@/lib/market/decimal";
import { PortfolioService, ProviderUnavailableError, valueHolding } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { buildSnapshot } from "@/lib/market/snapshot";
import { inspectMint, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { mintAccount, token } from "../fixtures/market";
import { acct, marketFor, OWNER, ratesFixture, USDC, WSOL } from "../fixtures/portfolio";

const NOW = 1_800_000_000_000;
const cfg = { apiKey: "secret-key-123", baseUrl: "https://api.coingecko.com/api/v3" };
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const noSleep = async () => {};

/** Fake CoinGecko behind the real client. Onchain USD prices: USDC 1, WSOL 150. Direct prices come from `direct`. */
function server(direct: (u: URL) => Response, opts: { rates?: () => Response } = {}) {
  const urls: URL[] = [];
  const f = vi.fn(async (u: URL) => {
    urls.push(u);
    const path = u.pathname.replace("/api/v3", "");
    if (path === "/exchange_rates") return opts.rates ? opts.rates() : res(200, ratesFixture);
    if (path === "/simple/token_price/solana") return direct(u);
    const addrs = decodeURIComponent(path.split("/").pop()!).split(",");
    if (path.includes("/onchain/simple/")) {
      const price: Record<string, string> = { [USDC]: "1", [WSOL]: "150" };
      return res(200, { data: { attributes: { token_prices: Object.fromEntries(addrs.map((a) => [a, price[a]])), total_reserve_in_usd: Object.fromEntries(addrs.map((a) => [a, "5000000"])) } } });
    }
    if (path.includes("/tokens/multi/")) {
      return res(200, { data: addrs.map((a) => ({ id: `solana_${a}`, attributes: token(a, { symbol: "TKN", name: "Token", decimals: a === WSOL ? 9 : 6, coingecko_coin_id: `id-${a.slice(0, 4)}` }).attributes })) });
    }
    return res(404, {});
  });
  return { f, urls };
}

function build(srv: ReturnType<typeof server>, accounts = [acct(USDC, 2_000_000n)]) {
  const client = new CoinGeckoClient(cfg, { fetch: srv.f as unknown as typeof fetch, sleep: noSleep });
  const market = new MarketService({ client, fetchMints: (async (m: string[]) => m.map(() => mintAccount(TOKEN_PROGRAM, undefined, 6))) as never, now: () => NOW });
  return { market, svc: new PortfolioService({ market, fetchTokenAccounts: (async () => accounts) as never, fetchLamports: async () => 0n, now: () => NOW }) };
}

const directBody = (ngn: number, eur: number) => res(200, { [USDC]: { ngn, eur, last_updated_at: 1_800_000_000 } });

describe("CoinGeckoClient.fiatTokenPrices", () => {
  it("requests the solana platform with lowercase currencies and returns plain decimal text", async () => {
    const srv = server(() => res(200, { [USDC]: { ngn: 1368.4028039881325, eur: 0.00000012, last_updated_at: 1 }, other: null, [WSOL]: { ngn: "x", usd: -1 } }));
    const client = new CoinGeckoClient(cfg, { fetch: srv.f as unknown as typeof fetch, sleep: noSleep });
    const out = await client.fiatTokenPrices([USDC, WSOL], ["NGN", "EUR"]);
    const url = srv.urls[0];
    expect(url.pathname).toBe("/api/v3/simple/token_price/solana");
    expect(url.searchParams.get("contract_addresses")).toBe(`${USDC},${WSOL}`);
    expect(url.searchParams.get("vs_currencies")).toBe("ngn,eur");
    expect(out[USDC].ngn).toMatch(/^1368\.4028039881/);
    expect(parseDecimal(out[USDC].eur)).toBe(parseDecimal("0.00000012"));
    expect(out[USDC].ngn.includes("e")).toBe(false);
    expect(out[USDC]).not.toHaveProperty("last_updated_at");
    expect(out[WSOL]).toBeUndefined();
  });

  it("rejects an oversized batch and makes no call for an empty one", async () => {
    const srv = server(() => res(200, {}));
    const client = new CoinGeckoClient(cfg, { fetch: srv.f as unknown as typeof fetch, sleep: noSleep });
    await expect(client.fiatTokenPrices(Array(101).fill(USDC), ["ngn"])).rejects.toThrow("batch_too_large");
    expect(await client.fiatTokenPrices([], ["ngn"])).toEqual({});
    expect(srv.f).not.toHaveBeenCalled();
  });
});

describe("tokenPriceIn", () => {
  const rates = usdRatesFrom(ratesFixture, NOW);
  const base = { priceUsd: parseDecimal("2"), fiatPrices: { NGN: parseDecimal("3100")! }, fiatFetchedAt: NOW };

  it("uses the direct price when fresh, even if it differs from USD times the rate", () => {
    expect(tokenPriceIn(base, "NGN", rates, NOW)).toEqual({ price: parseDecimal("3100"), source: "direct" });
  });
  it("uses the direct price with no exchange rates at all", () => {
    expect(tokenPriceIn(base, "NGN", null, NOW).source).toBe("direct");
  });
  it("converts the USD price when the currency has no direct price (EUR here) or the direct price is stale", () => {
    expect(tokenPriceIn(base, "EUR", rates, NOW)).toEqual({ price: parseDecimal("1.8"), source: "converted" });
    const later = NOW + 301_000;
    expect(tokenPriceIn(base, "NGN", usdRatesFrom(ratesFixture, later), later)).toEqual({ price: parseDecimal("3000"), source: "converted" });
  });
  it("never uses a direct USD price: USD stays the onchain price", () => {
    expect(tokenPriceIn({ ...base, fiatPrices: { USD: parseDecimal("9")! } }, "USD", rates, NOW)).toEqual({ price: parseDecimal("2"), source: "converted" });
  });
  it("throws when there is neither a direct price nor rates", () => {
    expect(() => tokenPriceIn({ ...base, fiatPrices: undefined }, "NGN", null, NOW)).toThrow("fx_missing_currency");
  });
});

describe("valueHolding with a direct price", () => {
  const info = inspectMint(mintAccount(TOKEN_PROGRAM, undefined, 6));
  const snap = (extra = {}) => ({ ...buildSnapshot(USDC, marketFor(USDC), NOW, "fixture"), ...extra });
  it("values with the direct NGN price and needs no exchange rates", () => {
    const v = valueHolding({ spendable: 2_000_000n, decimals: 6 }, info, snap({ fiatPrices: { NGN: parseDecimal("1400")! }, fiatFetchedAt: NOW }), null, "NGN", NOW);
    expect(v.ok && v.fiat).toBe(parseDecimal("2800"));
    expect(v.ok && v.priceUsd).toBe(parseDecimal("1"));
  });
  it("without a direct price and without rates it is rates_unavailable", () => {
    expect(valueHolding({ spendable: 2_000_000n, decimals: 6 }, info, snap(), null, "NGN", NOW)).toEqual({ ok: false, reason: "rates_unavailable" });
  });
});

describe("MarketService.batchSnapshots direct prices", () => {
  it("attaches CoinGecko's direct NGN and EUR price and leaves the USD price untouched", async () => {
    const { market } = build(server(() => directBody(1400.5, 0.93)));
    const snap = (await market.batchSnapshots([USDC])).get(USDC)!;
    expect(snap.priceUsd).toBe(parseDecimal("1"));
    expect(snap.fiatPrices?.NGN).toBe(parseDecimal("1400.5"));
    expect(snap.fiatPrices?.EUR).toBe(parseDecimal("0.93"));
    expect(snap.fiatFetchedAt).toBe(NOW);
  });

  it.each([
    ["a 400 (keyless tier, more than one address)", () => res(400, {})],
    ["an outage", () => res(503, {})],
    ["a malformed body", () => new Response("<html>", { status: 200 })],
    ["an unlisted token", () => res(200, {})],
  ])("keeps the snapshot without a direct price on %s, in a single call", async (_n, direct) => {
    const srv = server(direct);
    const { market } = build(srv);
    const snap = (await market.batchSnapshots([USDC, WSOL])).get(USDC)!;
    expect(snap.priceUsd).toBe(parseDecimal("1"));
    expect(snap.fiatPrices).toBeUndefined();
    expect(srv.urls.filter((u) => u.pathname.endsWith("/simple/token_price/solana")).length).toBeLessThanOrEqual(3);
    if (_n.startsWith("a 400")) expect(srv.urls.filter((u) => u.pathname.endsWith("/simple/token_price/solana")).length).toBe(1);
  });
});

describe("PortfolioService with direct prices", () => {
  it("shows the NGN value from CoinGecko's direct price, not USD times the exchange rate", async () => {
    const { svc } = build(server(() => directBody(1400, 0.93)));
    const { tokens } = await svc.portfolio(OWNER, "NGN");
    // 2 USDC at the direct 1400 NGN. The exchange rate fixture would give 1500 per USD (3000).
    expect(tokens[0].fiatText).toBe("\u20a62,800.00");
    expect(tokens[0].priceText).toBe("\u20a61,400.00");
    expect(tokens[0].priceUsd).toBe("1.000000000000");
  });

  it("falls back to USD times /exchange_rates when CoinGecko gives no direct price", async () => {
    const { svc } = build(server(() => res(503, {})));
    const { tokens } = await svc.portfolio(OWNER, "NGN");
    expect(tokens[0].fiatText).toBe("\u20a63,000.00");
  });

  it("still lists tokens in NGN when /exchange_rates is down but direct prices exist", async () => {
    const { svc } = build(server(() => directBody(1400, 0.93), { rates: () => res(503, {}) }));
    const { tokens } = await svc.portfolio(OWNER, "NGN");
    expect(tokens[0].fiatText).toBe("\u20a62,800.00");
  });

  it("fails as before when /exchange_rates is down and there is no direct price", async () => {
    const { svc } = build(server(() => res(503, {}), { rates: () => res(503, {}) }));
    await expect(svc.portfolio(OWNER, "NGN")).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it("USD display ignores direct prices", async () => {
    const { svc } = build(server(() => directBody(1400, 0.93)));
    expect((await svc.portfolio(OWNER, "USD")).tokens[0].fiatText).toBe("$2.00");
  });
});
