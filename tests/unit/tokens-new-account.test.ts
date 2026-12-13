import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const exchange = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ sessionClient: async () => ({ auth: { exchangeCodeForSession: exchange } }) }));

import { GET as callback } from "@/app/auth/callback/route";
import { classifyCallbackError, isAuthCallbackPath } from "@/lib/auth/callback-failure";
import { CoinGeckoClient, CoinGeckoError } from "@/lib/market/coingecko-client";
import { PortfolioService, ProviderUnavailableError } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { createUsdcLogoResolver, LOGO_HIT_TTL_MS, LOGO_MISS_TTL_MS } from "@/lib/market/usdc-logo";
import { failureReason, PORTFOLIO_ERROR_TEXT } from "@/features/tokens/use-portfolio";
import { marketFailure, marketFailureFields } from "@/server/market/http";
import { TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { mintAccount, token } from "../fixtures/market";
import { acct, OWNER, ratesFixture, USDC, WSOL } from "../fixtures/portfolio";

const NOW = 1_800_000_000_000;
const GOOD = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const BAD = "SoLXq9C9bQ2T8JZpL1m2nA5YdVf4n4Qk3b7bR6yXabcd";
const cfg = { apiKey: "secret-key-123", baseUrl: "https://api.coingecko.com/api/v3" };
const res = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const noSleep = async () => {};

/** A fake CoinGecko HTTP server behind the real client. Addresses in BAD make a multi address call return 404. */
function http(over: { prices?: (addrs: string[]) => Response; multi?: (addrs: string[]) => Response; rates?: () => Response } = {}) {
  const calls: string[] = [];
  const priceOf: Record<string, string> = { [WSOL]: "150", [GOOD]: "2", [USDC]: "1" };
  const f = vi.fn(async (u: URL) => {
    const path = u.pathname.replace("/api/v3", "");
    calls.push(path);
    if (path === "/exchange_rates") return over.rates ? over.rates() : res(200, ratesFixture);
    const addrs = decodeURIComponent(path.split("/").pop()!).split(",");
    if (path.includes("/token_price/")) {
      if (over.prices) return over.prices(addrs);
      if (addrs.includes(BAD)) return res(404, { error: "not found" });
      return res(200, { data: { attributes: { token_prices: Object.fromEntries(addrs.filter((a) => priceOf[a]).map((a) => [a, priceOf[a]])), total_reserve_in_usd: Object.fromEntries(addrs.map((a) => [a, "5000000"])) } } });
    }
    if (path.includes("/tokens/multi/")) {
      if (over.multi) return over.multi(addrs);
      if (addrs.includes(BAD)) return res(404, {});
      return res(200, { data: addrs.map((a) => ({ id: `solana_${a}`, attributes: token(a, { symbol: "TKN", name: "Token", decimals: a === WSOL ? 9 : 6, coingecko_coin_id: `id-${a.slice(0, 4)}`, image_url: "https://coin-images.coingecko.com/x.png" }).attributes })) });
    }
    return res(404, {});
  });
  return { f, calls };
}

function build(opts: { lamports?: bigint; accounts?: ReturnType<typeof acct>[]; server?: ReturnType<typeof http> } = {}) {
  const server = opts.server ?? http();
  const client = new CoinGeckoClient(cfg, { fetch: server.f as unknown as typeof fetch, sleep: noSleep });
  const market = new MarketService({
    client,
    fetchMints: (async (mints: string[]) => mints.map((m) => mintAccount(TOKEN_PROGRAM, undefined, m === WSOL ? 9 : 6))) as never,
    now: () => NOW,
  });
  const svc = new PortfolioService({ market, fetchTokenAccounts: (async () => opts.accounts ?? []) as never, fetchLamports: async () => opts.lamports ?? 0n, now: () => NOW });
  return { svc, server };
}

describe("portfolio with a new or unusual wallet", () => {
  it("empty wallet: empty portfolio, no CoinGecko call at all", async () => {
    const { svc, server } = build();
    expect(await svc.portfolio(OWNER, "USD")).toEqual({ currency: "USD", tokens: [], truncated: false, partial: false });
    expect(server.f).not.toHaveBeenCalled();
  });

  it("only native SOL: lists SOL", async () => {
    const { svc } = build({ lamports: 2_000_000_000n });
    const { tokens } = await svc.portfolio(OWNER, "USD");
    expect(tokens.map((t) => t.symbol)).toEqual(["SOL"]);
  });

  it("an unknown mint that CoinGecko answers 404 for is skipped and the rest still load", async () => {
    const { svc, server } = build({ lamports: 2_000_000_000n, accounts: [acct(GOOD, 5_000_000n), acct(BAD, 9_000_000n)] });
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens.map((t) => t.mint).sort()).toEqual([GOOD, WSOL].sort());
    // The bad address was isolated by splitting, not by failing the whole load.
    expect(server.calls.filter((c) => c.includes("/token_price/")).length).toBeGreaterThan(1);
  });

  it("a wallet holding only a mint CoinGecko refuses is an empty portfolio, not an outage", async () => {
    const { svc } = build({ accounts: [acct(BAD, 9_000_000n)] });
    expect(await svc.portfolio(OWNER, "USD")).toMatchObject({ tokens: [], partial: false });
  });

  it("a 400 for one address is skipped", async () => {
    const server = http({ prices: (a) => (a.includes(BAD) ? res(400, {}) : res(200, { data: { attributes: { token_prices: { [GOOD]: "2" }, total_reserve_in_usd: { [GOOD]: "5000000" } } } })) });
    const { svc } = build({ accounts: [acct(GOOD, 5_000_000n), acct(BAD, 1n)], server });
    expect((await svc.portfolio(OWNER, "USD")).tokens.map((t) => t.mint)).toEqual([GOOD]);
  });

  it("a batch response with no entries, null prices, a missing data object or non string values is not fatal", async () => {
    for (const body of [
      { data: { attributes: { token_prices: {} } } },
      { data: { attributes: { token_prices: null, total_reserve_in_usd: null } } },
      { data: null },
      {},
      { data: { attributes: { token_prices: { [GOOD]: null, [WSOL]: 5 } } } },
    ]) {
      const { svc } = build({ accounts: [acct(GOOD, 5_000_000n)], server: http({ prices: () => res(200, body) }) });
      expect(await svc.portfolio(OWNER, "USD")).toMatchObject({ tokens: [], partial: false });
    }
  });

  it("a priced token without image, name or symbol still loads (identity fields are optional)", async () => {
    const server = http({ multi: (a) => res(200, { data: a.map((x) => ({ id: x, attributes: { address: x, coingecko_coin_id: "id-x" } })) }) });
    const { svc } = build({ accounts: [acct(GOOD, 5_000_000n)], server });
    const { tokens } = await svc.portfolio(OWNER, "USD");
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ mint: GOOD, symbol: null, imageUrl: null });
  });

  it("a token info response missing entries or refused for one address skips only that token", async () => {
    const server = http({ multi: (a) => (a.includes(GOOD) && a.length > 1 ? res(404, {}) : a.includes(GOOD) ? res(200, { data: [] }) : res(200, { data: a.map((x) => ({ id: x, attributes: { address: x, symbol: "SOL", name: "Wrapped SOL", decimals: 9, coingecko_coin_id: "sol" } })) })) });
    const { svc } = build({ lamports: 2_000_000_000n, accounts: [acct(GOOD, 5_000_000n)], server });
    expect((await svc.portfolio(OWNER, "USD")).tokens.map((t) => t.mint)).toEqual([WSOL]);
  });

  it("a malformed (non JSON) price body for one address is skipped", async () => {
    const server = http({ prices: (a) => (a.includes(BAD) ? new Response("<html>", { status: 200 }) : res(200, { data: { attributes: { token_prices: { [GOOD]: "2" }, total_reserve_in_usd: { [GOOD]: "5" + "0".repeat(6) } } } })) });
    const { svc } = build({ accounts: [acct(GOOD, 5_000_000n), acct(BAD, 1n)], server });
    expect((await svc.portfolio(OWNER, "USD")).tokens.map((t) => t.mint)).toEqual([GOOD]);
  });

  it("a genuine CoinGecko 429 is reported as unavailable (rate_limited), with diagnostics", async () => {
    const { svc } = build({ lamports: 2_000_000_000n, server: http({ prices: () => res(429, {}, { "retry-after": "120" }) }) });
    const err = await svc.portfolio(OWNER, "USD").catch((e) => e);
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect(err).toMatchObject({ provider: "coingecko", stage: "prices", cause: { code: "rate_limited", status: 429 } });
  });

  it("outage (503), auth error (401) and timeout are reported as unavailable", async () => {
    for (const make of [() => res(503, {}), () => res(401, {})]) {
      const { svc } = build({ lamports: 2_000_000_000n, server: http({ prices: make }) });
      await expect(svc.portfolio(OWNER, "USD")).rejects.toMatchObject({ provider: "coingecko" });
    }
    const timeoutServer = http();
    const ok = timeoutServer.f.getMockImplementation()!;
    timeoutServer.f.mockImplementation(async (u: URL) => {
      if (u.pathname.includes("/token_price/")) throw Object.assign(new Error("t"), { name: "TimeoutError" });
      return ok(u);
    });
    const { svc } = build({ lamports: 2_000_000_000n, server: timeoutServer });
    await expect(svc.portfolio(OWNER, "USD")).rejects.toMatchObject({ provider: "coingecko", cause: { code: "unavailable", detail: { kind: "timeout" } } });
  });

  it("the exchange rate outage is unavailable at the rates stage", async () => {
    const { svc } = build({ lamports: 2_000_000_000n, server: http({ rates: () => res(503, {}) }) });
    await expect(svc.portfolio(OWNER, "USD")).rejects.toMatchObject({ provider: "coingecko", stage: "rates" });
  });
});

describe("client calls and error diagnostics", () => {
  it("never calls CoinGecko for an empty address list", async () => {
    const f = vi.fn();
    const c = new CoinGeckoClient(cfg, { fetch: f as unknown as typeof fetch });
    expect(await c.tokenPrices([])).toEqual({ prices: {}, reserves: {} });
    expect(await c.tokensMulti([])).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });

  it("maps 400, 404 and 422 to rejected and other failures to the right kind", async () => {
    const run = (r: () => Response | Promise<Response>) => new CoinGeckoClient(cfg, { fetch: (async () => r()) as unknown as typeof fetch, sleep: noSleep }).tokenPrices([GOOD, BAD]).catch((e) => e as CoinGeckoError);
    for (const s of [400, 404, 422]) expect(await run(() => res(s, {}))).toMatchObject({ code: "rejected", status: s, detail: { kind: "http_status", addresses: 2, endpoint: "/onchain/simple/networks/solana/token_price/{addresses}" } });
    expect(await run(() => res(503, {}))).toMatchObject({ code: "unavailable", detail: { kind: "http_status" } });
    expect(await run(() => new Response("{", { status: 200 }))).toMatchObject({ code: "malformed", detail: { kind: "schema_invalid" } });
    expect(await run(() => Promise.reject(new TypeError("fetch failed")))).toMatchObject({ code: "unavailable", detail: { kind: "network" } });
  });

  it("the log fields carry endpoint, status, kind and address count, and no address or key", async () => {
    const err = await new CoinGeckoClient(cfg, { fetch: (async () => res(404, {})) as unknown as typeof fetch }).tokenPrices([GOOD, BAD]).catch((e) => e);
    const fields = marketFailureFields(err);
    expect(fields).toEqual({ code: "rejected", status: 404, errorKind: "http_status", endpoint: "/onchain/simple/networks/solana/token_price/{addresses}", addresses: 2 });
    const text = JSON.stringify(fields);
    expect(text).not.toContain(GOOD);
    expect(text).not.toContain(cfg.apiKey);
  });

  it("wraps a provider failure with the stage and the CoinGecko cause", () => {
    const cause = new CoinGeckoError("rate_limited", 429, { endpoint: "/x", kind: "http_status", addresses: 7 });
    expect(marketFailureFields(new ProviderUnavailableError("coingecko", "prices", cause))).toEqual({
      code: "coingecko_unavailable", stage: "prices", status: 429, errorKind: "http_status", endpoint: "/x", addresses: 7, causeCode: "rate_limited",
    });
    expect(marketFailureFields(new Error("boom"))).toEqual({ code: "unexpected" });
  });

  it("the failure response and log carry a safe source, never details", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const market = await marketFailure(new ProviderUnavailableError("coingecko", "prices", new CoinGeckoError("unavailable", 503, { endpoint: "/e", kind: "http_status", addresses: 3 })));
    expect(market.status).toBe(503);
    expect(await market.json()).toEqual({ error: "market_unavailable", source: "market", message: "Token data is unavailable right now. Try again shortly." });
    const wallet = await marketFailure(new ProviderUnavailableError("rpc", "lamports"));
    expect((await wallet.json()).source).toBe("wallet");
    const line = JSON.parse(String(spy.mock.calls[0][0]));
    expect(line).toMatchObject({ event: "market_data_failure", code: "coingecko_unavailable", stage: "prices", status: 503, errorKind: "http_status", endpoint: "/e", addresses: 3 });
    spy.mockRestore();
  });
});

describe("USDC logo", () => {
  const url = "https://coin-images.coingecko.com/usdc.png";
  it("uses the snapshot image, falls back to token info, and ignores the wallet", async () => {
    const snap = vi.fn(async () => null);
    const info = vi.fn(async () => url);
    const resolve = createUsdcLogoResolver({ fromSnapshot: snap, fromTokenInfo: info, now: () => NOW });
    expect(await resolve(USDC)).toBe(url);
    expect(snap).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(USDC);
  });
  it("does not ask token info when the snapshot has the image", async () => {
    const info = vi.fn(async () => "x");
    expect(await createUsdcLogoResolver({ fromSnapshot: async () => url, fromTokenInfo: info })(USDC)).toBe(url);
    expect(info).not.toHaveBeenCalled();
  });
  it("caches a hit for hours and a miss for a minute, and returns null (letter fallback) when nothing is available", async () => {
    let t = NOW;
    const snap = vi.fn(async () => {
      throw new Error("down");
    });
    const info = vi.fn(async (): Promise<string | null> => null);
    const resolve = createUsdcLogoResolver({ fromSnapshot: snap, fromTokenInfo: info, now: () => t });
    expect(await resolve(USDC)).toBeNull();
    await resolve(USDC);
    expect(info).toHaveBeenCalledTimes(1);
    t += LOGO_MISS_TTL_MS + 1;
    info.mockResolvedValue(url);
    expect(await resolve(USDC)).toBe(url);
    t += LOGO_HIT_TTL_MS - 1;
    await resolve(USDC);
    expect(info).toHaveBeenCalledTimes(2);
    expect(await createUsdcLogoResolver({ fromSnapshot: snap, fromTokenInfo: info })("")).toBeNull();
  });
  it("MarketService.tokenImage reads CoinGecko token info only, and returns null on a provider error", async () => {
    const ok = build();
    const market = new MarketService({ client: new CoinGeckoClient(cfg, { fetch: ok.server.f as unknown as typeof fetch }), fetchMints: (async () => []) as never });
    expect(await market.tokenImage(USDC)).toBe("https://coin-images.coingecko.com/x.png");
    const down = new MarketService({ client: new CoinGeckoClient(cfg, { fetch: (async () => res(503, {})) as unknown as typeof fetch, sleep: noSleep }), fetchMints: (async () => []) as never });
    expect(await down.tokenImage(USDC)).toBeNull();
    const evil = new MarketService({ client: new CoinGeckoClient(cfg, { fetch: (async () => res(200, { data: [{ id: "a", attributes: { address: USDC, image_url: "http://evil.example/x.png" } }] })) as unknown as typeof fetch }), fetchMints: (async () => []) as never });
    expect(await evil.tokenImage(USDC)).toBeNull();
  });
});

describe("portfolio failure text", () => {
  it("picks the message from the API source and falls back safely", () => {
    expect(PORTFOLIO_ERROR_TEXT[failureReason({ source: "market" })]).toBe("Token prices are unavailable right now.");
    expect(PORTFOLIO_ERROR_TEXT[failureReason({ source: "wallet" })]).toBe("Your wallet balance couldn't be read right now.");
    for (const body of [null, {}, { source: "<script>" }, "x", 5]) expect(failureReason(body)).toBe("unknown");
    expect(PORTFOLIO_ERROR_TEXT.unknown).toBe("Your tokens are unavailable right now. Try again shortly.");
  });
});

describe("/auth/callback", () => {
  // Block body: a returned function would run as teardown and call the mock again.
  beforeEach(() => {
    exchange.mockReset();
  });
  const call = (q: string) => callback(new Request(`https://app.example/auth/callback?${q}`) as never);

  it("is exempt from the proxy session refresh, and nothing else is", () => {
    expect(isAuthCallbackPath("/auth/callback")).toBe(true);
    expect(isAuthCallbackPath("/auth/callback/")).toBe(true);
    for (const p of ["/app", "/auth/callbackx", "/login", "/auth/callback/evil", "/x/auth/callback"]) expect(isAuthCallbackPath(p)).toBe(false);
  });
  it("classifies a missing PKCE verifier as a different browser, anything else as an invalid link", () => {
    expect(classifyCallbackError({ name: "AuthPKCECodeVerifierMissingError", message: "x" })).toBe("browser");
    expect(classifyCallbackError(new Error("PKCE code verifier not found in storage"))).toBe("browser");
    expect(classifyCallbackError({ name: "AuthApiError", message: "expired" })).toBe("link");
    expect(classifyCallbackError(undefined)).toBe("link");
  });
  it("a different browser goes to the login page with the browser message, not to the destination", async () => {
    exchange.mockResolvedValue({ error: { name: "AuthPKCECodeVerifierMissingError", message: "PKCE code verifier not found in storage." } });
    const res = await call("code=abc&next=/app");
    expect(res.headers.get("location")).toBe("https://app.example/login?error=browser");
  });
  it("a thrown refresh_token_not_found or other error is handled, not unhandled", async () => {
    exchange.mockRejectedValue(Object.assign(new Error("Invalid Refresh Token: Refresh Token Not Found"), { name: "AuthApiError", code: "refresh_token_not_found", status: 400 }));
    const res = await call("code=abc");
    expect(res.headers.get("location")).toBe("https://app.example/login?error=link");
  });
  it("a good code still goes only to the validated destination", async () => {
    exchange.mockResolvedValue({ error: null });
    expect((await call("code=abc&next=https://evil.example")).headers.get("location")).toBe("https://app.example/signup");
  });
});
