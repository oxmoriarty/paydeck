import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient, CoinGeckoError } from "@/lib/market/coingecko-client";
import { FxUnavailableError, fiatToUsd, usdRatesFrom, usdToFiat } from "@/lib/market/fx";
import { formatDecimal, parseDecimal } from "@/lib/market/decimal";
import { MarketService } from "@/lib/market/service";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { MINT, mintAccount, pool, poolsResponse } from "../fixtures/market";

const res = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const cfg = { apiKey: "test-key", baseUrl: "https://api.coingecko.com/api/v3" };
const noSleep = async () => {};

describe("CoinGecko client", () => {
  it("uses the demo header on api host and the pro header on pro-api host, key never in URL", async () => {
    const f = vi.fn(async () => res(200, poolsResponse([pool({ address: "A" })])));
    await new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch }).tokenPools(MINT);
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect((init.headers as Record<string, string>)["x-cg-demo-api-key"]).toBe("test-key");
    expect(url.toString()).not.toContain("test-key");
    expect(url.pathname).toBe(`/api/v3/onchain/networks/solana/tokens/${MINT}/pools`);

    const g = vi.fn(async () => res(200, poolsResponse([])));
    await new CoinGeckoClient({ ...cfg, baseUrl: "https://pro-api.coingecko.com/api/v3" }, { fetch: g as unknown as typeof fetch }).tokenPools(MINT);
    expect(((g.mock.calls[0] as unknown as [URL, RequestInit])[1].headers as Record<string, string>)["x-cg-pro-api-key"]).toBe("test-key");
  });

  it("retries 429 honoring retry-after, then succeeds", async () => {
    const sleep = vi.fn(noSleep);
    const f = vi.fn().mockResolvedValueOnce(res(429, {}, { "retry-after": "2" })).mockResolvedValueOnce(res(200, poolsResponse([])));
    await new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch, sleep }).tokenPools(MINT);
    expect(f).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("bounds retries on 5xx and reports unavailable", async () => {
    const f = vi.fn(async () => res(503, {}));
    await expect(new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch, sleep: noSleep }).tokenPools(MINT)).rejects.toMatchObject({ code: "unavailable" });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("does not wait for an excessive retry-after", async () => {
    const f = vi.fn(async () => res(429, {}, { "retry-after": "120" }));
    await expect(new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch, sleep: noSleep }).tokenPools(MINT)).rejects.toMatchObject({ code: "rate_limited" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("maps plan restriction and auth errors without retrying", async () => {
    const f403 = vi.fn(async () => res(403, {}));
    await expect(new CoinGeckoClient(cfg, { fetch: f403 as unknown as typeof fetch }).tokenPools(MINT)).rejects.toMatchObject({ code: "plan_restricted" });
    const f10005 = vi.fn(async () => res(400, { status: { error_code: 10005 } }));
    await expect(new CoinGeckoClient(cfg, { fetch: f10005 as unknown as typeof fetch }).tokenPools(MINT)).rejects.toMatchObject({ code: "plan_restricted" });
    const f401 = vi.fn(async () => res(401, {}));
    await expect(new CoinGeckoClient(cfg, { fetch: f401 as unknown as typeof fetch }).tokenPools(MINT)).rejects.toMatchObject({ code: "unauthorized" });
    expect(f401).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed bodies", async () => {
    const f = vi.fn(async () => res(200, { data: "nope" }));
    await expect(new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch }).tokenPools(MINT)).rejects.toBeInstanceOf(CoinGeckoError);
  });
});

// FIXTURE rates, not real values. 1 BTC = 100000 USD = 150000000 NGN = 90000 EUR.
const ratesFixture = { rates: { usd: { value: 100000, type: "fiat" }, ngn: { value: 150000000, type: "fiat" }, eur: { value: 90000, type: "fiat" }, btc: { value: 1, type: "crypto" } } };

describe("fiat conversion (D-07)", () => {
  const NOW = 1_800_000_000_000;
  const rates = usdRatesFrom(ratesFixture, NOW);

  it("derives USD to NGN/EUR from BTC denominated rates exactly", () => {
    const usd = parseDecimal("10")!;
    expect(formatDecimal(usdToFiat(usd, "NGN", rates, NOW), 2)).toBe("15000.00");
    expect(formatDecimal(usdToFiat(usd, "EUR", rates, NOW), 2)).toBe("9.00");
    expect(formatDecimal(usdToFiat(usd, "USD", rates, NOW), 2)).toBe("10.00");
    expect(formatDecimal(fiatToUsd(parseDecimal("15000")!, "NGN", rates, NOW), 2)).toBe("10.00");
  });

  it("refuses stale rates and missing currencies", () => {
    expect(() => usdToFiat(1n, "NGN", rates, NOW + 301_000)).toThrow(FxUnavailableError);
    expect(() => usdRatesFrom({ rates: { usd: { value: 1, type: "fiat" } } }, NOW)).toThrow(FxUnavailableError);
    expect(() => usdRatesFrom({ rates: { ...ratesFixture.rates, ngn: { value: 5, type: "crypto" } } }, NOW)).toThrow(FxUnavailableError);
  });
});

function service(opts: { tokenPools?: () => Promise<unknown>; accounts?: (m: string[]) => Promise<unknown>; clock: { t: number }; rates?: () => Promise<unknown> }) {
  const client = {
    tokenPools: vi.fn(opts.tokenPools ?? (async () => poolsResponse([pool({ address: "A" })]))),
    exchangeRates: vi.fn(opts.rates ?? (async () => ratesFixture)),
  };
  const fetchMints = vi.fn(opts.accounts ?? (async (m: string[]) => m.map(() => mintAccount(TOKEN_PROGRAM))));
  const svc = new MarketService({ client: client as never, fetchMints: fetchMints as never, now: () => opts.clock.t });
  return { svc, client, fetchMints };
}

describe("MarketService", () => {
  it("eligibility check always refetches market data and mint state at payment time", async () => {
    const clock = { t: 1_800_000_000_000 };
    const { svc, client, fetchMints } = service({ clock });
    await svc.checkEligibility(MINT, 1_000_000_000n);
    await svc.checkEligibility(MINT, 1_000_000_000n);
    expect(client.tokenPools).toHaveBeenCalledTimes(2);
    expect(fetchMints).toHaveBeenCalledTimes(2);
  });

  it("eligibility check rejects when CoinGecko is down and no cache exists", async () => {
    const { svc } = service({ clock: { t: 1_800_000_000_000 }, tokenPools: async () => { throw new CoinGeckoError("plan_restricted"); } });
    const r = await svc.checkEligibility(MINT, 1n);
    expect(r.result.status).toBe("rejected");
    expect(r.result.reasons).toContain("MARKET_UNAVAILABLE");
  });

  it("rejects Token-2022 transfer fee mints end to end and invalid mint strings", async () => {
    const { svc } = service({ clock: { t: 1 }, accounts: async (m) => m.map(() => mintAccount(TOKEN_2022_PROGRAM, [{ extension: "transferFeeConfig" }])) });
    expect((await svc.checkEligibility(MINT, 1n)).result.reasons).toContain("EXT_TRANSFER_FEE");
    await expect(svc.checkEligibility("not a mint", 1n)).rejects.toThrow("invalid_mint");
  });

  it("treats RPC failure as mint check unavailable, not as a pass", async () => {
    const { svc } = service({ clock: { t: 1_800_000_000_000 }, accounts: async () => { throw new Error("rpc_unavailable"); } });
    const r = await svc.checkEligibility(MINT, 1n);
    expect(r.result.reasons).toEqual(["MINT_CHECK_UNAVAILABLE"]);
  });

  it("serves usable FX cache and fails when stale and CoinGecko is down", async () => {
    const clock = { t: 1_800_000_000_000 };
    let down = false;
    const { svc } = service({ clock, rates: async () => { if (down) throw new CoinGeckoError("unavailable"); return ratesFixture; } });
    await svc.usdRates();
    down = true;
    clock.t += 200_000;
    await expect(svc.usdRates()).resolves.toBeDefined();
    clock.t += 200_000;
    await expect(svc.usdRates()).rejects.toBeInstanceOf(FxUnavailableError);
  });
});

describe("token price batch with the 24 hour change", () => {
  const A = "So11111111111111111111111111111111111111112";
  const B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const body = (change: unknown) => ({
    data: { attributes: { token_prices: { [A]: "150.5", [B]: "1.0" }, total_reserve_in_usd: { [A]: "1000000", [B]: "2000000" }, h24_price_change_percentage: change } },
  });
  const deps = (f: unknown) => ({ fetch: f as typeof fetch, sleep: noSleep });

  it.each([
    ["strings", { [A]: "-1.8867250098940773", [B]: "0.5" }, { [A]: "-1.8867250098940773", [B]: "0.5" }],
    ["numbers and nulls (dropped)", { [A]: 1.5, [B]: null }, {}],
    ["a null object", null, {}],
  ])("keeps every price when the change comes as %s", async (_n, change, expected) => {
    const f = vi.fn(async () => res(200, body(change)));
    const out = await new CoinGeckoClient(cfg, deps(f)).tokenPrices([A, B]);
    expect(out.prices).toEqual({ [A]: "150.5", [B]: "1.0" });
    expect(out.changes).toEqual(expected);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("asks again without the change when CoinGecko refuses the request carrying it", async () => {
    const f = vi.fn(async (url: URL) => (url.searchParams.has("include_24hr_price_change") ? res(400, {}) : res(200, body(undefined))));
    const out = await new CoinGeckoClient(cfg, deps(f)).tokenPrices([A, B]);
    expect(out.prices).toEqual({ [A]: "150.5", [B]: "1.0" });
    expect(out.changes).toEqual({});
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("a refusal of every request is a pricing failure, not an empty wallet", async () => {
    const client = { tokenPrices: vi.fn(async () => { throw new CoinGeckoError("rejected", 400); }), tokensMulti: vi.fn(async () => []) };
    const svc = new MarketService({ client: client as never, fetchMints: (async () => []) as never, now: () => 1 });
    const out = await svc.batchSnapshots([A, B]);
    expect(out.get(A)).toBeNull();
    expect(out.get(B)).toBeNull();
    expect((out as { failure?: unknown }).failure).toBeInstanceOf(CoinGeckoError);
  });

  it("a refused address next to answered ones is only unknown", async () => {
    const client = {
      tokenPrices: vi.fn(async (m: string[]) => {
        if (m.includes(B)) {
          if (m.length > 1) throw new CoinGeckoError("rejected", 400);
          throw new CoinGeckoError("rejected", 404);
        }
        return { prices: { [A]: "150.5" }, reserves: { [A]: "1000000" }, changes: {} };
      }),
      tokensMulti: vi.fn(async () => []),
    };
    const svc = new MarketService({ client: client as never, fetchMints: (async () => []) as never, now: () => 1 });
    const out = await svc.batchSnapshots([A, B]);
    expect(out.get(A)?.priceUsd).not.toBeNull();
    expect(out.get(B)?.hasPool).toBe(false);
    expect((out as { failure?: unknown }).failure).toBeUndefined();
  });

  it("a mint CoinGecko answers 404 for is unknown, not a failure", async () => {
    const client = { tokenPrices: vi.fn(async () => { throw new CoinGeckoError("rejected", 404); }), tokensMulti: vi.fn(async () => []) };
    const svc = new MarketService({ client: client as never, fetchMints: (async () => []) as never, now: () => 1 });
    expect((await svc.batchSnapshots([A])).get(A)?.hasPool).toBe(false);
  });
});
