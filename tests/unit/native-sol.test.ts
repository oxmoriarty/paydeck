import { describe, expect, it, vi } from "vitest";
import { PortfolioService, nativeHolding, WRAPPED_SOL_LABEL, WRAPPED_SOL_REASON_CODE } from "@/lib/market/portfolio";
import { MarketService } from "@/lib/market/service";
import { SOL_SAFETY_MARGIN_LAMPORTS } from "@/lib/payments/direct-usdc";
import { INSUFFICIENT_BALANCE_TEXT, rowState } from "@/lib/payments/token-row-state";
import { TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { acct, marketFor, OWNER, ratesFixture, USDC, WSOL } from "../fixtures/portfolio";

const NOW = 1_800_000_000_000;
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SOLX = "SoLXq9C9bQ2T8JZpL1m2nA5YdVf4n4Qk3b7bR6yXabcd";

const meta = (mint: string, symbol: string, name: string, decimals: number) => token(mint, { symbol, name, decimals, coingecko_coin_id: `cg-${symbol}` });
const sp = (mint: string, price: string) => pool({ address: `P${mint.slice(0, 6)}`, mint, price, reserve: "5000000", volume: "900000" });

function setup(opts: { lamports?: bigint; accounts?: ReturnType<typeof acct>[]; wsolName?: string; searchMints?: string[] } = {}) {
  const prices: Record<string, string> = { [WSOL]: "150", [BONK]: "2", [SOLX]: "1" };
  const metas = [meta(WSOL, "SOL", opts.wsolName ?? "Wrapped SOL", 9), meta(BONK, "BONK", "Bonk Coin", 6), meta(SOLX, "SOLX", "Solx Coin", 6)];
  const client = {
    tokenPools: vi.fn(async (m: string) => marketFor(m, { price: prices[m], symbol: "SOL", name: "Wrapped SOL", reserve: "5000000" })),
    exchangeRates: vi.fn(async () => ratesFixture),
    searchPools: vi.fn(async () => poolsResponse((opts.searchMints ?? [WSOL, BONK, SOLX]).map((m) => sp(m, prices[m])), [...metas, token(USDC, { symbol: "USDC", name: "Dollar Stable", decimals: 6, coingecko_coin_id: "usd-coin" })])),
    tokenPrices: vi.fn(async (mints: string[]) => ({
      prices: Object.fromEntries(mints.filter((m) => prices[m]).map((m) => [m, prices[m]])),
      reserves: Object.fromEntries(mints.map((m) => [m, "5000000"])),
    })),
    tokensMulti: vi.fn(async (mints: string[]) => mints.map((m) => metas.find((t) => t.attributes.address === m)!.attributes)),
  };
  const fetchMints = vi.fn(async (mints: string[]) => mints.map((m) => mintAccount(TOKEN_PROGRAM, undefined, m === WSOL ? 9 : 6)));
  const market = new MarketService({ client: client as never, fetchMints: fetchMints as never, now: () => NOW });
  const fetchLamports = vi.fn(async () => opts.lamports ?? 0n);
  const svc = new PortfolioService({ market, fetchTokenAccounts: (async () => opts.accounts ?? []) as never, fetchLamports, now: () => NOW });
  return { svc, client, fetchLamports };
}

const TWO_SOL = 2_000_000_000n;

describe("native SOL in the portfolio", () => {
  it("lists native SOL from the lamport balance, priced by CoinGecko, with the full balance as quantity", async () => {
    const { svc, fetchLamports } = setup({ lamports: TWO_SOL });
    const { tokens } = await svc.portfolio(OWNER, "USD");
    expect(fetchLamports).toHaveBeenCalledWith(OWNER);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ mint: WSOL, native: true, symbol: "SOL", name: "Solana", decimals: 9, spendableText: "2", fiatText: "$300.00", priceUsd: "150.000000000000", frozenBaseUnits: "0", frozenText: null, unsupported: [] });
  });

  it("shows the full balance but makes only the balance above the fee reserve spendable", async () => {
    const { svc } = setup({ lamports: TWO_SOL });
    const row = (await svc.portfolio(OWNER, "USD")).tokens[0];
    expect(row.spendableText).toBe("2");
    expect(row.spendableBaseUnits).toBe((TWO_SOL - SOL_SAFETY_MARGIN_LAMPORTS).toString());
    expect(nativeHolding(TWO_SOL)).toMatchObject({ spendable: TWO_SOL - SOL_SAFETY_MARGIN_LAMPORTS, total: TWO_SOL, frozen: 0n });
    // $300 owed is exactly 2 SOL, which would leave no SOL for the fee, so the row is greyed with the balance message.
    expect(rowState({ ...row, held: true, serverReason: null }, "300000000")).toEqual({ selectable: false, reason: INSUFFICIENT_BALANCE_TEXT });
    expect(rowState({ ...row, held: true, serverReason: null }, "150000000").selectable).toBe(true);
  });

  it("groups the quantity and keeps nine decimals", async () => {
    const { svc } = setup({ lamports: 1_234_567_891_011n });
    expect((await svc.portfolio(OWNER, "USD")).tokens[0].spendableText).toBe("1,234.567891011");
  });

  it("hides native SOL when the balance is zero", async () => {
    const { svc } = setup({ lamports: 0n });
    expect((await svc.portfolio(OWNER, "USD")).tokens).toEqual([]);
  });

  it("keeps wrapped SOL in token accounts as its own row that cannot pay, named differently from native SOL", async () => {
    const { svc } = setup({ lamports: TWO_SOL, accounts: [acct(WSOL, 500_000_000n), acct(BONK, 3_000_000n)] });
    const { tokens } = await svc.portfolio(OWNER, "USD");
    const native = tokens.find((t) => t.native)!;
    const wrapped = tokens.find((t) => t.mint === WSOL && !t.native)!;
    expect(native).toMatchObject({ symbol: "SOL", name: "Solana", spendableText: "2" });
    expect(wrapped).toMatchObject({ symbol: "SOL", name: "Wrapped SOL", spendableText: "0.5", accountCount: 1 });
    expect(wrapped.unsupported[0].code).toBe(WRAPPED_SOL_REASON_CODE);
    expect(tokens.map((t) => t.mint)).toContain(BONK);
  });

  it("labels the wrapped row Wrapped SOL when CoinGecko names the mint like the native asset", async () => {
    const { svc } = setup({ lamports: TWO_SOL, accounts: [acct(WSOL, 500_000_000n)], wsolName: "Solana" });
    const wrapped = (await svc.portfolio(OWNER, "USD")).tokens.find((t) => t.mint === WSOL && !t.native)!;
    expect(wrapped.name).toBe(WRAPPED_SOL_LABEL);
  });

  it("is not listed when native SOL is not configured", async () => {
    const { svc } = setup();
    const noNative = new PortfolioService({ market: (svc as never as { deps: { market: never } }).deps.market, fetchTokenAccounts: (async () => []) as never, now: () => NOW });
    expect((await noNative.portfolio(OWNER, "USD")).tokens).toEqual([]);
  });
});

describe("balanceOf for the wrapped SOL mint", () => {
  it("uses native lamports less the reserve and ignores wrapped SOL token accounts", async () => {
    const { svc } = setup({ lamports: TWO_SOL, accounts: [acct(WSOL, 900n)] });
    expect(await svc.balanceOf(OWNER, WSOL)).toEqual({ spendable: TWO_SOL - SOL_SAFETY_MARGIN_LAMPORTS, frozen: 0n });
  });
  it("is zero when the lamports do not exceed the reserve", async () => {
    const { svc } = setup({ lamports: SOL_SAFETY_MARGIN_LAMPORTS });
    expect((await svc.balanceOf(OWNER, WSOL)).spendable).toBe(0n);
  });
});

describe("native SOL in search", () => {
  for (const q of ["SOL", "sol", "Solana"]) {
    it(`"${q}" returns native SOL with the real balance and value, first`, async () => {
      const { svc } = setup({ lamports: TWO_SOL, accounts: [acct(SOLX, 9_000_000n)], searchMints: q === "Solana" ? [BONK] : [WSOL, BONK, SOLX] });
      const res = await svc.searchTokens(OWNER, q, "USD");
      const first = res.results[0];
      expect(first).toMatchObject({ mint: WSOL, native: true, symbol: "SOL", name: "Solana", held: true, spendableText: "2", fiatText: "$300.00", serverReason: null });
      expect(rowState(first, "150000000")).toEqual({ selectable: true, reason: null });
      expect(rowState(first, "300000000").reason).toBe(INSUFFICIENT_BALANCE_TEXT);
    });
  }

  it("shows native SOL greyed with 0 when the balance is zero, without a liquidity or volume reason", async () => {
    const { svc } = setup({ lamports: 0n, searchMints: [BONK] });
    const row = (await svc.searchTokens(OWNER, "Solana", "USD")).results.find((r) => r.native)!;
    expect(row).toMatchObject({ mint: WSOL, held: false, spendableText: "0", serverReason: null });
    expect(rowState(row).selectable).toBe(false);
  });

  it("returns wrapped SOL as a separate row only when held, and it cannot be selected", async () => {
    const { svc } = setup({ lamports: TWO_SOL, accounts: [acct(WSOL, 500_000_000n)] });
    const rows = (await svc.searchTokens(OWNER, "sol", "USD")).results.filter((r) => r.mint === WSOL);
    expect(rows.map((r) => [r.native, r.name])).toEqual([
      [true, "Solana"],
      [false, "Wrapped SOL"],
    ]);
    expect(rowState(rows[1], "1000000")).toMatchObject({ selectable: false });
    const none = setup({ lamports: TWO_SOL });
    expect((await none.svc.searchTokens(OWNER, "sol", "USD")).results.filter((r) => r.mint === WSOL)).toHaveLength(1);
  });

  it("a mint search for the wrapped SOL mint returns the native row", async () => {
    const { svc } = setup({ lamports: TWO_SOL });
    const res = await svc.searchTokens(OWNER, WSOL, "USD");
    expect(res.results[0]).toMatchObject({ mint: WSOL, native: true, held: true, spendableText: "2", fiatText: "$300.00" });
    const one = await svc.searchMint(OWNER, WSOL, "USD");
    expect(one).toMatchObject({ outcome: "held", selectable: true });
    expect(one.token).toMatchObject({ native: true, spendableText: "2", fiatText: "$300.00" });
  });
});
