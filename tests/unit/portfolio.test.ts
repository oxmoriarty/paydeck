import { describe, expect, it, vi } from "vitest";
import { CoinGeckoError, includedTokens } from "@/lib/market/coingecko-client";
import { aggregateHoldings, formatFiat, formatTokenAmount, isValidAddress, PortfolioService, ProviderUnavailableError, valueHolding } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { formatDecimal, parseDecimal } from "@/lib/market/decimal";
import { usdRatesFrom } from "@/lib/market/fx";
import { buildSnapshot } from "@/lib/market/snapshot";
import { inspectMint, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import type { WalletTokenAccount } from "@/lib/solana/rpc-token-accounts";
import { mintAccount } from "../fixtures/market";
import { acct, marketFor, OWNER, ratesFixture, USDC, USDT, WSOL } from "../fixtures/portfolio";

const NOW = 1_800_000_000_000;

function setup(opts: {
  accounts?: WalletTokenAccount[] | (() => Promise<WalletTokenAccount[]>);
  markets?: Record<string, ReturnType<typeof marketFor> | "throw">;
  mints?: Record<string, ReturnType<typeof mintAccount> | null>;
  rates?: () => Promise<unknown>;
  clock?: { t: number };
} = {}) {
  const clock = opts.clock ?? { t: NOW };
  const client = {
    tokenPools: vi.fn(async (mint: string) => {
      const m = opts.markets?.[mint];
      if (m === "throw") throw new CoinGeckoError("unavailable");
      return m ?? marketFor(mint);
    }),
    exchangeRates: vi.fn(opts.rates ?? (async () => ratesFixture)),
    // Batch endpoints are derived from the same per-mint fixtures.
    tokenPrices: vi.fn(async (mints: string[]) => {
      const prices: Record<string, string> = {};
      const reserves: Record<string, string> = {};
      for (const m of mints) {
        if (opts.markets?.[m] === "throw") throw new CoinGeckoError("unavailable");
        const snap = buildSnapshot(m, (opts.markets?.[m] as ReturnType<typeof marketFor> | undefined) ?? marketFor(m), NOW, "fixture");
        if (snap.hasPool && snap.priceUsd !== null) {
          prices[m] = formatDecimal(snap.priceUsd, 12);
          reserves[m] = formatDecimal(snap.liquidityUsd ?? 0n, 6);
        }
      }
      return { prices, reserves };
    }),
    tokensMulti: vi.fn(async (mints: string[]) =>
      mints.map((m) => {
        const t = includedTokens((opts.markets?.[m] as ReturnType<typeof marketFor> | undefined) ?? marketFor(m)).get(`solana_${m}`)![0];
        return t;
      }),
    ),
  };
  const fetchMints = vi.fn(async (mints: string[]) =>
    mints.map((m) => (opts.mints && m in opts.mints ? opts.mints[m] : mintAccount(TOKEN_PROGRAM, undefined, m === WSOL ? 9 : 6))),
  );
  const market = new MarketService({ client: client as never, fetchMints: fetchMints as never, now: () => clock.t });
  const fetchTokenAccounts = vi.fn(typeof opts.accounts === "function" ? opts.accounts : async () => opts.accounts ?? []);
  const svc = new PortfolioService({ market, fetchTokenAccounts: fetchTokenAccounts as never, now: () => clock.t });
  return { svc, client, fetchMints, fetchTokenAccounts, clock };
}

describe("aggregateHoldings", () => {
  it("sums accounts per mint, separating spendable from frozen, ignoring uninitialized", () => {
    const h = aggregateHoldings([
      acct(USDC, 1_000_000n),
      acct(USDC, 550_000n, { address: "second" }),
      acct(USDC, 7_000_000n, { state: "frozen" }),
      acct(USDC, 9n, { state: "uninitialized" }),
      acct(WSOL, 0n),
    ]);
    const usdc = h.find((x) => x.mint === USDC)!;
    expect(usdc).toMatchObject({ spendable: 1_550_000n, frozen: 7_000_000n, accountCount: 3, decimals: 6 });
    expect(h.find((x) => x.mint === WSOL)).toMatchObject({ spendable: 0n, frozen: 0n });
    expect(h.filter((x) => x.mint === USDC)).toHaveLength(1);
  });

  it("drops a mint whose accounts disagree on decimals or program", () => {
    expect(aggregateHoldings([acct(USDC, 1n), acct(USDC, 1n, { decimals: 9, address: "b" })])).toEqual([]);
    expect(aggregateHoldings([acct(USDC, 1n), acct(USDC, 1n, { program: "token-2022", address: "b" })])).toEqual([]);
  });
});

describe("formatting", () => {
  it("formats token amounts exactly and fiat in the currency", () => {
    expect(formatTokenAmount(1_550_000n, 6)).toBe("1.55");
    expect(formatTokenAmount(1_000_000n, 6)).toBe("1");
    expect(formatTokenAmount(1n, 9)).toBe("0.000000001");
    expect(formatTokenAmount(546_000_000_000n, 6)).toBe("546,000");
    expect(formatTokenAmount(1_234_567_891_000n, 6)).toBe("1,234,567.891");
    expect(formatTokenAmount(500_000n, 6)).toBe("0.5");
    expect(formatTokenAmount(999n, 0)).toBe("999");
    expect(formatTokenAmount(123_456_789_012_345_678_901_234_567n, 6)).toBe("123,456,789,012,345,678,901.234567");
    expect(formatFiat(parseDecimal("1415.11")!, "NGN")).toBe("\u20a61,415.11");
    expect(formatFiat(parseDecimal("0.001")!, "NGN")).toBe("<\u20a60.01");
    expect(formatFiat(parseDecimal("1.55")!, "USD")).toBe("$1.55");
    expect(formatFiat(parseDecimal("2325")!, "NGN")).toBe("\u20a62,325.00");
    expect(formatFiat(parseDecimal("0.001")!, "EUR")).toBe("<\u20ac0.01");
  });

  it("validates addresses as 32 byte base58", () => {
    expect(isValidAddress(USDC)).toBe(true);
    expect(isValidAddress("short")).toBe(false);
    expect(isValidAddress("0OIl" + "1".repeat(40))).toBe(false);
    expect(isValidAddress("1".repeat(44))).toBe(false); // 44 chars decoding to 43 bytes
  });
});

describe("valueHolding", () => {
  const rates = usdRatesFrom(ratesFixture, NOW);
  const info = inspectMint(mintAccount(TOKEN_PROGRAM, undefined, 6));
  const snap = (over = {}) => buildSnapshot(USDC, marketFor(USDC, over), NOW, "fixture");
  const h = { spendable: 1_550_000n, decimals: 6 };

  it("values in the preferred currency without assuming USD", () => {
    const usd = valueHolding(h, info, snap(), rates, "USD", NOW);
    const ngn = valueHolding(h, info, snap(), rates, "NGN", NOW);
    expect(usd.ok && usd.fiat).toBe(parseDecimal("1.55"));
    expect(ngn.ok && ngn.fiat).toBe(parseDecimal("2325"));
  });

  it.each([
    ["missing price", { price: null }, "malformed_market"],
    ["zero price", { price: "0" }, "no_price"],
    ["no pool (not indexed)", { noPool: true }, "not_indexed"],
    ["decimals mismatch with CoinGecko", { decimals: 9 }, "decimals_mismatch"],
  ])("rejects %s", (_n, over, reason) => {
    expect(valueHolding(h, info, snap(over), rates, "USD", NOW)).toEqual({ ok: false, reason });
  });

  it("rejects stale prices and stale rates, and zero fiat value", () => {
    expect(valueHolding(h, info, snap(), rates, "USD", NOW + 301_000)).toEqual({ ok: false, reason: "stale_price" });
    const old = buildSnapshot(USDC, marketFor(USDC), NOW + 600_000, "fixture");
    expect(valueHolding(h, info, old, rates, "USD", NOW + 600_000)).toEqual({ ok: false, reason: "rates_unavailable" });
    expect(valueHolding({ spendable: 1n, decimals: 6 }, info, snap({ price: "0.000000000000000001" }), rates, "USD", NOW)).toEqual({ ok: false, reason: "zero_value" });
  });

  it("rejects when on-chain decimals differ from the token account", () => {
    expect(valueHolding({ spendable: 1n, decimals: 9 }, info, snap(), rates, "USD", NOW)).toEqual({ ok: false, reason: "decimals_mismatch" });
  });
});

describe("PortfolioService.portfolio", () => {
  it("lists only spendable, valued tokens, aggregated per mint, formatted with identity", async () => {
    const { svc } = setup({
      accounts: [
        acct(USDC, 1_000_000n),
        acct(USDC, 550_000n, { address: "two" }),
        acct(WSOL, 0n), // zero balance
        acct(USDT, 5_000_000n, { state: "frozen" }), // frozen only
      ],
      markets: { [USDC]: marketFor(USDC, { symbol: "USDC", name: "USD Coin", image: "https://coin-images.coingecko.com/x.png" }) },
    });
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens).toHaveLength(1);
    expect(out.tokens[0]).toMatchObject({
      mint: USDC,
      symbol: "USDC",
      name: "USD Coin",
      imageUrl: "https://coin-images.coingecko.com/x.png",
      spendableText: "1.55",
      accountCount: 2,
      fiatText: "$1.55",
      currency: "USD",
    });
  });

  it("drops logo URLs outside the allowed CoinGecko hosts instead of showing them", async () => {
    const { svc } = setup({ accounts: [acct(USDC, 1_000_000n)], markets: { [USDC]: marketFor(USDC, { image: "https://evil.example/x.png" }) } });
    expect((await svc.portfolio(OWNER, "USD")).tokens[0].imageUrl).toBeNull();
  });

  it("values in the preferred currency", async () => {
    const { svc } = setup({ accounts: [acct(USDC, 1_550_000n)] });
    expect((await svc.portfolio(OWNER, "NGN")).tokens[0].fiatText).toBe("\u20a62,325.00");
    expect((await svc.portfolio(OWNER, "EUR")).tokens[0].fiatText).toBe("\u20ac1.39");
  });

  it("omits tokens without a reliable positive valuation (missing price, zero fiat, not indexed) and invents nothing", async () => {
    const { svc } = setup({
      accounts: [acct(USDC, 1_000_000n), acct(USDT, 1_000_000n), acct(WSOL, 1n)],
      markets: { [USDC]: marketFor(USDC, { price: null }), [USDT]: marketFor(USDT, { noPool: true }), [WSOL]: marketFor(WSOL, { price: "0.000000000000000001" }) },
    });
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens).toEqual([]);
    expect(out.partial).toBe(false);
  });

  it("shows frozen amounts separately and never counts them as spendable", async () => {
    const { svc } = setup({ accounts: [acct(USDC, 2_000_000n), acct(USDC, 3_000_000n, { state: "frozen", address: "f" })] });
    const t = (await svc.portfolio(OWNER, "USD")).tokens[0];
    expect(t.spendableText).toBe("2");
    expect(t.frozenText).toBe("3");
    expect(t.fiatText).toBe("$2.00");
  });

  it("keeps unsupported Token-2022 holdings visible with a reason (visibility is not eligibility)", async () => {
    const { svc } = setup({
      accounts: [acct(USDC, 1_000_000n, { program: "token-2022" })],
      mints: { [USDC]: mintAccount(TOKEN_2022_PROGRAM, [{ extension: "transferHook" }], 6) },
    });
    const t = (await svc.portfolio(OWNER, "USD")).tokens[0];
    expect(t.unsupported.map((u) => u.code)).toEqual(["EXT_TRANSFER_HOOK"]);
  });

  it("orders by value and has no duplicates", async () => {
    const { svc } = setup({ accounts: [acct(USDC, 1_000_000n), acct(USDT, 9_000_000n), acct(USDC, 1_000_000n, { address: "b" })] });
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens.map((t) => t.mint)).toEqual([USDT, USDC]);
  });

  it("returns an empty list for an empty wallet without calling CoinGecko", async () => {
    const { svc, client } = setup({ accounts: [] });
    expect((await svc.portfolio(OWNER, "USD")).tokens).toEqual([]);
    expect(client.tokenPrices).not.toHaveBeenCalled();
  });

  it("fails visibly when RPC, CoinGecko prices or rates are unavailable", async () => {
    await expect(setup({ accounts: async () => { throw new Error("rpc_unavailable"); } }).svc.portfolio(OWNER, "USD")).rejects.toMatchObject({ provider: "rpc" });
    await expect(setup({ accounts: [acct(USDC, 1n)], markets: { [USDC]: "throw" } }).svc.portfolio(OWNER, "USD")).rejects.toMatchObject({ provider: "coingecko" });
    await expect(setup({ accounts: [acct(USDC, 1n)], rates: async () => { throw new CoinGeckoError("unavailable"); } }).svc.portfolio(OWNER, "USD")).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  const manyMints = (n: number) => Array.from({ length: n }, (_, i) => `Mint${String(i).padStart(4, "0")}`.padEnd(43, "1"));

  it("prices in batches of 100: 250 mints cost 3 price calls and no per-token pool calls", async () => {
    const mints = manyMints(250);
    const { svc, client } = setup({ accounts: mints.map((m, i) => acct(m, 1_000_000n, { address: `a${i}` })) });
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.truncated).toBe(false);
    expect(client.tokenPrices).toHaveBeenCalledTimes(3);
    expect(client.tokenPrices.mock.calls.map((c) => c[0].length)).toEqual([100, 100, 50]);
    expect(client.tokensMulti.mock.calls.map((c) => c[0].length)).toEqual([50, 50, 50, 50, 50]);
    expect(client.tokenPools).not.toHaveBeenCalled();
    expect(out.tokens).toHaveLength(250);
  });

  it("only asks for identity of tokens that have a price, so spam costs one price call", async () => {
    const mints = manyMints(100);
    const markets = Object.fromEntries(mints.map((m) => [m, marketFor(m, { noPool: true })]));
    const { svc, client } = setup({ accounts: mints.map((m, i) => acct(m, 1n, { address: `a${i}` })), markets });
    expect((await svc.portfolio(OWNER, "USD")).tokens).toEqual([]);
    expect(client.tokenPrices).toHaveBeenCalledTimes(1);
    expect(client.tokensMulti).not.toHaveBeenCalled();
  });

  it("ranks by fiat value before cutting and caps at 300 priced mints, saying so", async () => {
    const mints = manyMints(301);
    const { svc, client } = setup({ accounts: mints.map((m, i) => acct(m, BigInt(i + 1) * 1_000_000n, { address: `a${i}` })) });
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.truncated).toBe(true);
    expect(out.tokens).toHaveLength(300);
    expect(client.tokenPrices.mock.calls.reduce((n, c) => n + c[0].length, 0)).toBe(300);
    const values = out.tokens.map((t) => Number(t.fiatValue));
    expect(values).toEqual([...values].sort((a, b) => b - a));
  });

  it("does not cache prices between loads", async () => {
    const { svc, client } = setup({ accounts: [acct(USDC, 1_000_000n)] });
    await svc.portfolio(OWNER, "USD");
    await svc.portfolio(OWNER, "USD");
    expect(client.tokenPrices).toHaveBeenCalledTimes(2);
  });

  it("a failed price batch makes only its mints missing and the result partial", async () => {
    const mints = manyMints(150);
    const { svc, client } = setup({ accounts: mints.map((m, i) => acct(m, 1_000_000n, { address: `a${i}` })) });
    client.tokenPrices.mockRejectedValueOnce(new CoinGeckoError("unavailable"));
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.partial).toBe(true);
    expect(out.tokens).toHaveLength(50);
  });
});

describe("PortfolioService.searchMint outcomes", () => {
  const held = [acct(USDC, 1_550_000n)];

  it("invalid address never touches a provider", async () => {
    const { svc, fetchMints, client, fetchTokenAccounts } = setup();
    const r = await svc.searchMint(OWNER, "not-an-address", "USD");
    expect(r).toMatchObject({ outcome: "invalid_address", selectable: false });
    expect(fetchMints).not.toHaveBeenCalled();
    expect(client.tokenPools).not.toHaveBeenCalled();
    expect(fetchTokenAccounts).not.toHaveBeenCalled();
  });

  it("mint not found and not a mint", async () => {
    expect((await setup({ mints: { [USDC]: null } }).svc.searchMint(OWNER, USDC, "USD")).outcome).toBe("mint_not_found");
    const notMint = { owner: TOKEN_PROGRAM, data: { parsed: { type: "account", info: {} } } };
    expect((await setup({ mints: { [USDC]: notMint as never } }).svc.searchMint(OWNER, USDC, "USD")).outcome).toBe("not_a_mint");
  });

  it("unsupported program or extension, without calling CoinGecko", async () => {
    const hook = setup({ mints: { [USDC]: mintAccount(TOKEN_2022_PROGRAM, [{ extension: "transferHook" }], 6) } });
    const r = await hook.svc.searchMint(OWNER, USDC, "USD");
    expect(r).toMatchObject({ outcome: "unsupported", selectable: false, program: "token-2022" });
    expect(hook.client.tokenPools).not.toHaveBeenCalled();
    const prog = setup({ mints: { [USDC]: { owner: "11111111111111111111111111111111", data: {} } as never } });
    expect((await prog.svc.searchMint(OWNER, USDC, "USD")).outcome).toBe("unsupported");
  });

  it("not indexed in CoinGecko", async () => {
    const r = await setup({ accounts: held, markets: { [USDC]: marketFor(USDC, { noPool: true }) } }).svc.searchMint(OWNER, USDC, "USD");
    expect(r).toMatchObject({ outcome: "not_indexed", selectable: false });
  });

  it("not held is a clear state and is not selectable, but shows identity", async () => {
    const r = await setup({ accounts: [acct(WSOL, 5n)], markets: { [USDC]: marketFor(USDC, { symbol: "USDC" }) } }).svc.searchMint(OWNER, USDC, "USD");
    expect(r).toMatchObject({ outcome: "not_held", selectable: false, inPortfolio: false, token: null });
    expect(r.identity?.symbol).toBe("USDC");
  });

  it("a zero balance account counts as not held", async () => {
    expect((await setup({ accounts: [acct(USDC, 0n)] }).svc.searchMint(OWNER, USDC, "USD")).outcome).toBe("not_held");
  });

  it("frozen only is not selectable", async () => {
    const r = await setup({ accounts: [acct(USDC, 4_000_000n, { state: "frozen" })] }).svc.searchMint(OWNER, USDC, "USD");
    expect(r).toMatchObject({ outcome: "frozen_only", selectable: false, frozenText: "4" });
  });

  it("held but not reliably valued is not selectable", async () => {
    const r = await setup({ accounts: held, markets: { [USDC]: marketFor(USDC, { price: "0" }) } }).svc.searchMint(OWNER, USDC, "USD");
    expect(r).toMatchObject({ outcome: "valuation_unavailable", selectable: false, token: null });
  });

  it("held with a reliable value is selectable and flagged as already in the portfolio", async () => {
    const { svc } = setup({ accounts: [...held, acct(USDC, 1n, { address: "x" })] });
    const r = await svc.searchMint(OWNER, ` ${USDC} `, "USD");
    expect(r).toMatchObject({ outcome: "held", selectable: true, inPortfolio: true });
    expect(r.token?.mint).toBe(USDC);
    const list = await svc.portfolio(OWNER, "USD");
    expect(list.tokens.filter((t) => t.mint === USDC)).toHaveLength(1);
    expect(list.tokens[0].spendableBaseUnits).toBe(r.token?.spendableBaseUnits);
  });

  it("provider outages are explicit", async () => {
    await expect(setup({ mints: undefined, accounts: held }).svc.searchMint(OWNER, USDC, "USD")).resolves.toBeDefined();
    const rpcDown = setup({ accounts: held });
    rpcDown.fetchMints.mockRejectedValue(new Error("rpc_unavailable"));
    await expect(rpcDown.svc.searchMint(OWNER, USDC, "USD")).rejects.toMatchObject({ provider: "rpc" });
    await expect(setup({ accounts: held, markets: { [USDC]: "throw" } }).svc.searchMint(OWNER, USDC, "USD")).rejects.toMatchObject({ provider: "coingecko" });
    await expect(setup({ accounts: async () => { throw new Error("x"); } }).svc.searchMint(OWNER, USDC, "USD")).rejects.toMatchObject({ provider: "rpc" });
  });
});

describe("PortfolioService.portfolio with the 24 hour change and price text", () => {
  it("keeps the row and omits the change when CoinGecko sent a garbage one", async () => {
    const { svc, client } = setup({ accounts: [acct(USDC, 1_000_000n)] });
    const base = client.tokenPrices.getMockImplementation()!;
    client.tokenPrices.mockImplementation(async (m: string[]) => ({ ...(await base(m)), changes: { [USDC]: "not a number" } }));
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens).toHaveLength(1);
    expect(out.tokens[0].change24hPct).toBeUndefined();
    expect(out.tokens[0].fiatText).toBe("$1.00");
  });

  it("carries a valid change onto the row", async () => {
    const { svc, client } = setup({ accounts: [acct(USDC, 1_000_000n)] });
    const base = client.tokenPrices.getMockImplementation()!;
    client.tokenPrices.mockImplementation(async (m: string[]) => ({ ...(await base(m)), changes: { [USDC]: "-1.8867250098940773" } }));
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens[0]).toMatchObject({ change24hPct: -1.89, priceText: "$1.00" });
  });

  it("keeps the row when the price text cannot be computed", async () => {
    const { svc } = setup({ accounts: [acct(USDC, 1_000_000n)] });
    vi.spyOn(svc as never as { priceFiat: () => null }, "priceFiat").mockReturnValue(null);
    const out = await svc.portfolio(OWNER, "USD");
    expect(out.tokens).toHaveLength(1);
    expect(out.tokens[0].priceText).toBeUndefined();
    expect(out.tokens[0].fiatText).toBe("$1.00");
  });

  it("throws when CoinGecko refuses every price request, instead of returning an empty list", async () => {
    const { svc, client } = setup({ accounts: [acct(USDC, 1_000_000n)] });
    client.tokenPrices.mockImplementation(async () => {
      throw new CoinGeckoError("rejected", 400);
    });
    await expect(svc.portfolio(OWNER, "USD")).rejects.toMatchObject({ provider: "coingecko" });
  });

  it("still returns an empty list for a wallet with no tokens", async () => {
    const { svc } = setup({ accounts: [] });
    expect((await svc.portfolio(OWNER, "USD")).tokens).toEqual([]);
  });
});
