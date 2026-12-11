import { describe, expect, it, vi } from "vitest";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { FRESH_MAX_MS, MIN_LIQUIDITY_USD, MIN_VOLUME_24H_USD, USABLE_MAX_MS } from "@/lib/market/config";
import { evaluateEligibility, transferFeeFor, type EligibilityInput } from "@/lib/market/eligibility";
import { paymentFreshnessAction } from "@/lib/market/freshness";
import { MarketService } from "@/lib/market/service";
import { buildSnapshot } from "@/lib/market/snapshot";
import { decimal } from "@/lib/market/decimal";
import { inspectMint, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { MINT, mintAccount, pool, poolsResponse } from "../fixtures/market";

const NOW = 1_800_000_000_000;
const snap = (opts: Parameters<typeof pool>[0] = { address: "A" }, at = NOW) => buildSnapshot(MINT, poolsResponse([pool(opts)]), at, "fixture");
const okMint = inspectMint(mintAccount(TOKEN_PROGRAM));
const route = (over: Partial<NonNullable<EligibilityInput["route"]>> = {}) => ({ executable: true, priceImpactPct: "0.1", outAmountBaseUnits: "100000000", ...over });
const run = (over: Partial<EligibilityInput> = {}) => evaluateEligibility({ market: snap(), mint: okMint, now: NOW, amountBaseUnits: 1_000_000_000n, route: route(), ...over });

describe("config", () => {
  it("holds the documented thresholds in one place", () => {
    expect(MIN_LIQUIDITY_USD).toBe(decimal(50_000));
    expect(MIN_VOLUME_24H_USD).toBe(decimal(10_000));
    expect(FRESH_MAX_MS).toBe(120_000);
    expect(USABLE_MAX_MS).toBe(300_000);
  });
});

describe("payment specific rules", () => {
  it("insufficient balance boundary: equal passes, one less fails", () => {
    expect(run({ spendableBaseUnits: 1_000_000_000n }).reasons).toEqual([]);
    expect(run({ spendableBaseUnits: 999_999_999n }).reasons).toEqual(["INSUFFICIENT_BALANCE"]);
  });

  it("frozen balance never covers a payment and is explained", () => {
    expect(run({ spendableBaseUnits: 0n, frozenBaseUnits: 5_000_000_000n }).reasons).toEqual(["INSUFFICIENT_BALANCE", "ACCOUNT_FROZEN"]);
    expect(run({ spendableBaseUnits: 2_000_000_000n, frozenBaseUnits: 5n }).reasons).toEqual([]);
  });

  it("skips the balance rule when no balance is supplied", () => {
    expect(run().reasons).toEqual([]);
  });

  it("settlement boundary: output equal to the minimum passes, one below fails", () => {
    expect(run({ minimumUsdcBaseUnits: 100_000_000n }).reasons).toEqual([]);
    expect(run({ minimumUsdcBaseUnits: 100_000_001n }).reasons).toEqual(["SETTLEMENT_NOT_MET"]);
  });

  it("settlement needs a route output amount", () => {
    expect(run({ minimumUsdcBaseUnits: 1n, route: route({ outAmountBaseUnits: null }) }).reasons).toEqual(["SETTLEMENT_NOT_MET"]);
  });

  it("no route to USDC rejects", () => {
    expect(run({ route: { executable: false, priceImpactPct: null } }).reasons).toEqual(["ROUTE_NOT_EXECUTABLE"]);
  });

  it("liquidity and volume boundaries still apply to a payment", () => {
    expect(run({ market: snap({ address: "A", reserve: "50000" }) }).reasons).toEqual([]);
    expect(run({ market: snap({ address: "A", reserve: "49999.999999" }) }).reasons).toEqual(["LIQUIDITY_BELOW_MIN"]);
    expect(run({ market: snap({ address: "A", volume: "10000" }) }).reasons).toEqual([]);
    expect(run({ market: snap({ address: "A", volume: "9999.999999" }) }).reasons).toEqual(["VOLUME_BELOW_MIN"]);
  });

  it("price impact boundaries: 0.5 clean, above 0.5 warns, 1 warns, above 1 rejects", () => {
    expect(run({ route: route({ priceImpactPct: "0.5" }) }).status).toBe("eligible");
    expect(run({ route: route({ priceImpactPct: "0.500001" }) }).status).toBe("eligible_with_warning");
    expect(run({ route: route({ priceImpactPct: "1" }) }).status).toBe("eligible_with_warning");
    expect(run({ route: route({ priceImpactPct: "1.000001" }) }).reasons).toEqual(["IMPACT_EXCEEDS_MAX"]);
  });

  it("stale market data rejects at the 5 minute boundary", () => {
    expect(run({ market: snap(undefined, NOW - 300_000) }).reasons).toEqual([]);
    expect(run({ market: snap(undefined, NOW - 300_001) }).reasons).toEqual(["PRICE_STALE"]);
  });
});

describe("Token-2022 transfer fee", () => {
  const fee = (bps: number, max: number | string) => ({
    extension: "transferFeeConfig",
    state: {
      olderTransferFee: { epoch: 1, maximumFee: max, transferFeeBasisPoints: bps },
      newerTransferFee: { epoch: 2, maximumFee: max, transferFeeBasisPoints: bps },
    },
  });
  const t22 = (...ext: unknown[]) => inspectMint(mintAccount(TOKEN_2022_PROGRAM, ext as { extension: string }[]));

  it("reads the fee schedule, using the larger of older and newer", () => {
    const m = inspectMint({
      owner: TOKEN_2022_PROGRAM,
      data: {
        parsed: {
          type: "mint",
          info: {
            decimals: 9,
            isInitialized: true,
            extensions: [{ extension: "transferFeeConfig", state: { olderTransferFee: { maximumFee: "10", transferFeeBasisPoints: 50 }, newerTransferFee: { maximumFee: "20", transferFeeBasisPoints: 25 } } }],
          },
        },
      },
    });
    expect(m.ok).toBe(true);
    expect(m.transferFee).toEqual({ bps: 50, maximumFee: 20n });
  });

  it("still rejects a transfer fee config that cannot be read", () => {
    expect(t22({ extension: "transferFeeConfig" }).rejections).toEqual(["EXT_TRANSFER_FEE"]);
    expect(t22({ extension: "transferFeeConfig", state: { olderTransferFee: {}, newerTransferFee: {} } }).rejections).toEqual(["EXT_TRANSFER_FEE"]);
    expect(t22(fee(20_000, 1)).rejections).toEqual(["EXT_TRANSFER_FEE"]);
  });

  it("computes the fee with ceil and cap", () => {
    expect(transferFeeFor(1_000_000_000n, { bps: 100, maximumFee: 1n << 60n })).toBe(10_000_000n);
    expect(transferFeeFor(1_000_000_000n, { bps: 100, maximumFee: 5_000_000n })).toBe(5_000_000n);
    expect(transferFeeFor(1n, { bps: 1, maximumFee: 100n })).toBe(1n);
  });

  it("is accepted only when the net output meets the settlement minimum", () => {
    const mint = t22(fee(100, "1000000000000"));
    expect(mint.ok).toBe(true);
    // fee 1%: net output = 100,000,000 * 990,000,000 / 1,000,000,000 = 99,000,000
    expect(run({ mint, minimumUsdcBaseUnits: 99_000_000n })).toMatchObject({ reasons: [], warnings: ["TRANSFER_FEE_APPLIES"] });
    expect(run({ mint, minimumUsdcBaseUnits: 99_000_001n }).reasons).toEqual(["SETTLEMENT_NOT_MET"]);
  });

  it("honors the maximum fee cap", () => {
    const mint = t22(fee(100, 5_000_000));
    expect(run({ mint, minimumUsdcBaseUnits: 99_500_000n }).reasons).toEqual([]);
    expect(run({ mint, minimumUsdcBaseUnits: 99_500_001n }).reasons).toEqual(["SETTLEMENT_NOT_MET"]);
  });

  it("is rejected when no settlement threshold is known to account against", () => {
    expect(run({ mint: t22(fee(100, 1000)) }).reasons).toEqual(["SETTLEMENT_NOT_MET"]);
  });
});

describe("Token-2022 extension matrix", () => {
  const t22 = (...names: string[]) => inspectMint(mintAccount(TOKEN_2022_PROGRAM, names.map((extension) => ({ extension }))));
  it.each([
    [[], true, []],
    [["metadataPointer", "tokenMetadata"], true, []],
    [["transferHook"], false, ["EXT_TRANSFER_HOOK"]],
    [["confidentialTransferMint"], false, ["EXT_CONFIDENTIAL_TRANSFER"]],
    [["confidentialTransferFeeConfig"], false, ["EXT_CONFIDENTIAL_TRANSFER"]],
    [["nonTransferable"], false, ["EXT_NON_TRANSFERABLE"]],
    [["permanentDelegate"], false, ["EXT_UNSUPPORTED"]],
    [["defaultAccountState"], false, ["EXT_UNSUPPORTED"]],
    [["mintCloseAuthority"], false, ["EXT_UNSUPPORTED"]],
    [["brandNewExtension"], false, ["EXT_UNSUPPORTED"]],
    [["metadataPointer", "transferHook"], false, ["EXT_TRANSFER_HOOK"]],
  ] as [string[], boolean, string[]][])("%j => ok %s", (names, ok, rejections) => {
    const r = t22(...names);
    expect(r.ok).toBe(ok);
    expect(r.rejections).toEqual(rejections);
  });
});

describe("freshness actions at payment time", () => {
  it("use up to 2 min, refresh to 5 min, refresh or disable beyond", () => {
    expect(paymentFreshnessAction(0)).toBe("use");
    expect(paymentFreshnessAction(120_000)).toBe("use");
    expect(paymentFreshnessAction(120_001)).toBe("refresh");
    expect(paymentFreshnessAction(300_000)).toBe("refresh");
    expect(paymentFreshnessAction(300_001)).toBe("refresh_or_disable");
    expect(paymentFreshnessAction(Number.NaN)).toBe("refresh_or_disable");
  });
});

describe("MarketService.checkEligibility recheck", () => {
  function svcWith(clock: { t: number }, state: { down: boolean }) {
    const client = {
      tokenPools: vi.fn(async () => {
        if (state.down) throw new CoinGeckoError("unavailable");
        return poolsResponse([pool({ address: "A" })]);
      }),
      exchangeRates: vi.fn(),
    };
    const svc = new MarketService({ client: client as never, fetchMints: (async (m: string[]) => m.map(() => mintAccount(TOKEN_PROGRAM))) as never, now: () => clock.t });
    return { svc, client };
  }

  it("refetches at payment time and only falls back to data that is still fresh (<= 2 min)", async () => {
    const clock = { t: NOW };
    const state = { down: false };
    const { svc, client } = svcWith(clock, state);
    expect((await svc.checkEligibility(MINT, 1n)).result.reasons).toEqual([]);
    state.down = true;
    clock.t += 120_000;
    expect((await svc.checkEligibility(MINT, 1n)).result.reasons).toEqual([]);
    clock.t += 1;
    expect((await svc.checkEligibility(MINT, 1n)).result.reasons).toEqual(["MARKET_UNAVAILABLE"]);
    expect(client.tokenPools).toHaveBeenCalledTimes(3);
  });

  it("passes payment context (balance, minimum) into the rules", async () => {
    const { svc } = svcWith({ t: NOW }, { down: false });
    const r = await svc.checkEligibility(MINT, 10n, { executable: true, priceImpactPct: "0.1", outAmountBaseUnits: "5" }, { spendableBaseUnits: 9n, minimumUsdcBaseUnits: 6n });
    expect(r.result.reasons.sort()).toEqual(["INSUFFICIENT_BALANCE", "SETTLEMENT_NOT_MET"]);
  });
});
