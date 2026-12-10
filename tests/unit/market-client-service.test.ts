import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient, CoinGeckoError } from "@/lib/market/coingecko-client";
import { FxUnavailableError, fiatToUsd, usdRatesFrom, usdToFiat } from "@/lib/market/fx";
import { formatDecimal, parseDecimal } from "@/lib/market/decimal";
import { MarketService } from "@/lib/market/service";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { MINT, OTHER_MINT, mintAccount, pool, poolsResponse } from "../fixtures/market";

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

function service(opts: { tokenPools?: () => Promise<unknown>; top?: () => Promise<unknown>; accounts?: (m: string[]) => Promise<unknown>; clock: { t: number }; rates?: () => Promise<unknown> }) {
  const client = {
    tokenPools: vi.fn(opts.tokenPools ?? (async () => poolsResponse([pool({ address: "A" })]))),
    topSolanaPools: vi.fn(opts.top ?? (async () => poolsResponse([pool({ address: "A" })]))),
    exchangeRates: vi.fn(opts.rates ?? (async () => ratesFixture)),
  };
  const fetchMints = vi.fn(opts.accounts ?? (async (m: string[]) => m.map(() => mintAccount(TOKEN_PROGRAM))));
  const svc = new MarketService({ client: client as never, fetchMints: fetchMints as never, now: () => opts.clock.t });
  return { svc, client, fetchMints };
}

describe("MarketService", () => {
  it("lists CoinGecko tokens with eligibility and freshness, caching discovery", async () => {
    const clock = { t: 1_800_000_000_000 };
    const { svc, client } = service({ clock });
    const a = await svc.listTokens();
    clock.t += 30_000;
    await svc.listTokens();
    expect(client.topSolanaPools).toHaveBeenCalledTimes(1);
    expect(a.tokens.map((t) => t.mint).sort()).toEqual([MINT, OTHER_MINT].sort());
    expect(a.freshness.source).toBe("coingecko");
    expect(a.unavailable).toBe(false);
  });

  it("serves a usable cache during an outage, then disables everything (no fallback provider)", async () => {
    const clock = { t: 1_800_000_000_000 };
    let down = false;
    const { svc, fetchMints } = service({
      clock,
      top: async () => {
        if (down) throw new CoinGeckoError("unavailable");
        return poolsResponse([pool({ address: "A" })]);
      },
    });
    await svc.listTokens();
    down = true;
    clock.t += 200_000;
    expect((await svc.listTokens()).unavailable).toBe(false);
    clock.t += 200_000;
    const out = await svc.listTokens();
    expect(out.unavailable).toBe(true);
    expect(out.tokens).toEqual([]);
    expect(fetchMints).toHaveBeenCalled();
  });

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
