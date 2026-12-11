import { describe, expect, it, vi } from "vitest";
import { JupiterClient, JupiterError } from "@/lib/jupiter/client";
import { checkRoute } from "@/lib/jupiter/route";
import { evaluateEligibility } from "@/lib/market/eligibility";
import { buildSnapshot } from "@/lib/market/snapshot";
import { inspectMint, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { MINT, mintAccount, pool, poolsResponse } from "../fixtures/market";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { PAYER, RECIPIENT, USDC } from "../fixtures/solana";

const res = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const noSleep = async () => {};
const asFetch = (f: unknown) => f as unknown as typeof fetch;
const base = { baseUrl: "https://jupiter.test/swap/v2/", sleep: noSleep, minOrderIntervalMs: 0 };

describe("Jupiter /order adapter", () => {
  it("sends taker and receiver as query parameters and the key only as a header", async () => {
    const f = vi.fn(async () => res(200, await orderFixture()));
    await new JupiterClient({ ...base, apiKey: "secret-key", fetchImpl: asFetch(f) }).getOrder({
      inputMint: WSOL,
      outputMint: USDC,
      amount: "100000000",
      taker: PAYER,
      receiver: RECIPIENT,
    });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://jupiter.test/swap/v2/order");
    expect(Object.fromEntries(u.searchParams)).toEqual({ inputMint: WSOL, outputMint: USDC, amount: "100000000", taker: PAYER, receiver: RECIPIENT });
    expect(url).not.toContain("secret-key");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("secret-key");
  });

  it("works keyless (no key header) and defaults to the documented base URL", async () => {
    const f = vi.fn(async () => res(200, await orderFixture()));
    await new JupiterClient({ sleep: noSleep, minOrderIntervalMs: 0, fetchImpl: asFetch(f) }).getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.startsWith("https://api.jup.ag/swap/v2/order?")).toBe(true);
    expect((init.headers as Record<string, string>)["x-api-key"]).toBeUndefined();
  });

  it("retries 429 using x-ratelimit-reset, then succeeds", async () => {
    const sleep = vi.fn(noSleep);
    const now = 1_800_000_000_000;
    const f = vi
      .fn()
      .mockResolvedValueOnce(res(429, {}, { "x-ratelimit-reset": String(now / 1000 + 2) }))
      .mockResolvedValueOnce(res(200, await orderFixture()));
    await new JupiterClient({ ...base, sleep, now: () => now, fetchImpl: asFetch(f) }).getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" });
    expect(f).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("gives up after bounded retries with rate_limited", async () => {
    const f = vi.fn(async () => res(429, {}));
    await expect(new JupiterClient({ ...base, fetchImpl: asFetch(f) }).getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" })).rejects.toMatchObject({ code: "rate_limited" });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("spaces /order calls by the configured interval", async () => {
    let t = 10_000;
    const sleeps: number[] = [];
    const f = vi.fn(async () => res(200, await orderFixture()));
    const c = new JupiterClient({
      ...base,
      minOrderIntervalMs: 1000,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      fetchImpl: asFetch(f),
    });
    await c.getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" });
    await c.getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" });
    expect(sleeps).toEqual([1000]);
  });

  it("rejects malformed responses and unknown routers", async () => {
    const c = (b: unknown) => new JupiterClient({ ...base, fetchImpl: asFetch(vi.fn(async () => res(200, b))) });
    await expect(c({ nope: 1 }).getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" })).rejects.toMatchObject({ code: "malformed" });
    await expect(c({ ...(await orderFixture()), router: "mystery" }).getOrder({ inputMint: WSOL, outputMint: USDC, amount: "1" })).rejects.toMatchObject({ code: "malformed" });
  });
});

describe("Jupiter /execute adapter", () => {
  const call = (c: JupiterClient) => c.execute({ signedTransaction: "AAAA", requestId: "r1" });

  it("posts the signed transaction and request id as JSON", async () => {
    const f = vi.fn(async () => res(200, { status: "Success", signature: "S", code: 0, totalOutputAmount: "5" }));
    const out = await call(new JupiterClient({ ...base, apiKey: "k", fetchImpl: asFetch(f) }));
    expect(out.kind).toBe("success");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://jupiter.test/swap/v2/execute");
    expect(JSON.parse(init.body as string)).toEqual({ signedTransaction: "AAAA", requestId: "r1" });
  });

  it("reports a Failed status and a 400 rejection as outcomes", async () => {
    const failed = await call(new JupiterClient({ ...base, fetchImpl: asFetch(vi.fn(async () => res(200, { status: "Failed", code: -1005, signature: "S" }))) }));
    expect(failed).toMatchObject({ kind: "failed", response: { code: -1005 } });
    const rejected = await call(new JupiterClient({ ...base, fetchImpl: asFetch(vi.fn(async () => res(400, { error: "bad", code: -2 }))) }));
    expect(rejected).toEqual({ kind: "rejected", code: -2, error: "bad" });
  });

  it("never retries a timeout or a 5xx (ambiguous outcome)", async () => {
    const timeout = vi.fn(async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    });
    await expect(call(new JupiterClient({ ...base, fetchImpl: asFetch(timeout) }))).rejects.toMatchObject({ code: "timeout" });
    expect(timeout).toHaveBeenCalledTimes(1);
    const five = vi.fn(async () => res(500, { signature: "S" }));
    await expect(call(new JupiterClient({ ...base, fetchImpl: asFetch(five) }))).rejects.toBeInstanceOf(JupiterError);
    expect(five).toHaveBeenCalledTimes(1);
  });
});

describe("route check feeds eligibility", () => {
  const snap = buildSnapshot(MINT, poolsResponse([pool({ address: "PoolA" })]), 1_800_000_000_000, "fixture");
  const mint = inspectMint(mintAccount(TOKEN_PROGRAM));
  const quote = (b: unknown, status = 200) => new JupiterClient({ ...base, fetchImpl: asFetch(vi.fn(async () => res(status, b))) });

  it("returns eligible when market, mint and an executable low impact route all pass", async () => {
    const o = await orderFixture({ inAmount: "1000" });
    const route = await checkRoute(quote(o), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1000n });
    expect(route).toMatchObject({ executable: true, priceImpactPct: "0.037800" });
    const r = evaluateEligibility({ market: snap, mint, now: 1_800_000_000_000, amountBaseUnits: 1000n, route });
    expect(r.status).toBe("eligible");
  });

  it("flags high impact and rejects above the maximum", async () => {
    const warn = await checkRoute(quote(await orderFixture({ inAmount: "1000", priceImpact: -0.7 })), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1000n });
    expect(evaluateEligibility({ market: snap, mint, now: 1_800_000_000_000, route: warn }).status).toBe("eligible_with_warning");
    const high = await checkRoute(quote(await orderFixture({ inAmount: "1000", priceImpact: -2 })), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1000n });
    expect(evaluateEligibility({ market: snap, mint, now: 1_800_000_000_000, route: high }).reasons).toContain("IMPACT_EXCEEDS_MAX");
  });

  it("treats a 4xx as no route, a mismatching quote as not executable, and 5xx as an error", async () => {
    expect(await checkRoute(quote({}, 400), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1n })).toEqual({ executable: false, priceImpactPct: null });
    const mismatch = await checkRoute(quote(await orderFixture({ inAmount: "999" })), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1000n });
    expect(mismatch.executable).toBe(false);
    await expect(checkRoute(quote({}, 503), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1n })).rejects.toBeInstanceOf(JupiterError);
  });

  it("unknown impact is not eligible", async () => {
    const o = await orderFixture({ inAmount: "1000" });
    delete (o as { priceImpact?: number }).priceImpact;
    const route = await checkRoute(quote(o), { inputMint: WSOL, outputMint: USDC, amountBaseUnits: 1000n });
    expect(evaluateEligibility({ market: snap, mint, now: 1_800_000_000_000, route }).reasons).toContain("IMPACT_UNKNOWN");
  });
});
