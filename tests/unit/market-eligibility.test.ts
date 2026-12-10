import { describe, expect, it } from "vitest";
import { evaluateEligibility, type EligibilityResult } from "@/lib/market/eligibility";
import { buildSnapshot } from "@/lib/market/snapshot";
import { decimal, formatDecimal, fromBaseUnits, mul, parseDecimal } from "@/lib/market/decimal";
import { classifyAge } from "@/lib/market/freshness";
import { inspectMint, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { MINT, mintAccount, pool, poolsResponse, token } from "../fixtures/market";

const NOW = 1_800_000_000_000;
const okMint = inspectMint(mintAccount(TOKEN_PROGRAM));
const snap = (res = poolsResponse([pool({ address: "PoolA" })]), at = NOW) => buildSnapshot(MINT, res, at, "fixture");
const run = (over: Partial<Parameters<typeof evaluateEligibility>[0]> = {}): EligibilityResult =>
  evaluateEligibility({ market: snap(), mint: okMint, now: NOW, ...over });

describe("decimal", () => {
  it("parses plain decimals exactly and rejects exponents and signs", () => {
    expect(parseDecimal("0.1")! + parseDecimal("0.2")!).toBe(parseDecimal("0.3"));
    expect(parseDecimal("1e5")).toBeNull();
    expect(parseDecimal("-1")).toBeNull();
    expect(parseDecimal(null)).toBeNull();
    expect(formatDecimal(mul(fromBaseUnits(1_500_000_000n, 9), parseDecimal("150.5")!), 4)).toBe("225.7500");
  });
});

describe("freshness", () => {
  it("classifies 0-2, 2-5 and over 5 minutes", () => {
    expect(classifyAge(0)).toBe("fresh");
    expect(classifyAge(120_000)).toBe("fresh");
    expect(classifyAge(120_001)).toBe("usable");
    expect(classifyAge(300_000)).toBe("usable");
    expect(classifyAge(300_001)).toBe("stale");
    expect(classifyAge(-1)).toBe("stale");
  });
});

describe("eligibility rules", () => {
  it("passes market checks and waits for the Jupiter route (Phase 3)", () => {
    const r = run();
    expect(r.status).toBe("pending_route");
    expect(r.reasons).toEqual([]);
  });

  it("is eligible with an executable route and low impact", () => {
    expect(run({ route: { executable: true, priceImpactPct: "0.2" } }).status).toBe("eligible");
  });

  it("boundary: liquidity exactly 50000 passes, just below fails", () => {
    expect(run({ market: snap(poolsResponse([pool({ address: "A", reserve: "50000" })])) }).reasons).toEqual([]);
    expect(run({ market: snap(poolsResponse([pool({ address: "A", reserve: "49999.99" })])) }).reasons).toEqual(["LIQUIDITY_BELOW_MIN"]);
  });

  it("boundary: volume exactly 10000 passes, just below fails", () => {
    expect(run({ market: snap(poolsResponse([pool({ address: "A", volume: "10000" })])) }).reasons).toEqual([]);
    expect(run({ market: snap(poolsResponse([pool({ address: "A", volume: "9999.99" })])) }).reasons).toEqual(["VOLUME_BELOW_MIN"]);
  });

  it("does not sum liquidity across pools and applies thresholds to the selected pool", () => {
    const res = poolsResponse([pool({ address: "A", reserve: "30000" }), pool({ address: "B", reserve: "30000", volume: "50000" })]);
    expect(run({ market: snap(res) }).reasons).toEqual(["LIQUIDITY_BELOW_MIN"]);
  });

  it("selects the highest reserve pool, ties by address, ignoring pools without the mint", () => {
    const res = poolsResponse([
      pool({ address: "Z", reserve: "100000" }),
      pool({ address: "B", reserve: "100000" }),
      pool({ address: "Other", mint: "UnrelatedMint1111111111111111111111111111", reserve: "9000000" }),
    ]);
    expect(snap(res).poolAddress).toBe("B");
  });

  it("rejects when no pool contains the mint", () => {
    const res = poolsResponse([pool({ address: "A", mint: "UnrelatedMint1111111111111111111111111111" })]);
    expect(run({ market: snap(res) }).reasons).toContain("NO_POOL");
  });

  it("rejects missing mapping (no coingecko_coin_id)", () => {
    const res = poolsResponse([pool({ address: "A" })], [token(MINT, { coingecko_coin_id: null })]);
    expect(run({ market: snap(res) }).reasons).toContain("MAPPING_MISSING");
  });

  it("rejects ambiguous mapping", () => {
    const res = poolsResponse([pool({ address: "A" })], [token(MINT), token(MINT, { coingecko_coin_id: "other-coin" })]);
    expect(run({ market: snap(res) }).reasons).toEqual(["MAPPING_AMBIGUOUS"]);
  });

  it("rejects a mapping whose address differs only by case", () => {
    const res = poolsResponse([pool({ address: "A" })], [token(MINT, { address: MINT.toLowerCase() })]);
    expect(run({ market: snap(res) }).reasons).toContain("MAPPING_AMBIGUOUS");
  });

  it("rejects missing, zero and malformed price data without inventing values", () => {
    expect(run({ market: snap(poolsResponse([pool({ address: "A", price: null })])) }).reasons).toEqual(["DATA_MALFORMED"]);
    expect(run({ market: snap(poolsResponse([pool({ address: "A", price: "0" })])) }).reasons).toEqual(["PRICE_MISSING"]);
    expect(run({ market: snap(poolsResponse([pool({ address: "A", reserve: "abc" })])) }).reasons).toEqual(["DATA_MALFORMED"]);
    expect(run({ market: snap(poolsResponse([pool({ address: "A", volume: null })])) }).reasons).toEqual(["DATA_MALFORMED"]);
  });

  it("rejects stale price (over 5 minutes) and warns when usable (2 to 5 minutes)", () => {
    expect(run({ market: snap(undefined, NOW - 301_000) }).reasons).toEqual(["PRICE_STALE"]);
    const usable = run({ market: snap(undefined, NOW - 200_000) });
    expect(usable.reasons).toEqual([]);
    expect(usable.warnings).toEqual(["PRICE_REFRESH_RECOMMENDED"]);
  });

  it("rejects when market data is unavailable (no fallback)", () => {
    expect(run({ market: null }).reasons).toEqual(["MARKET_UNAVAILABLE"]);
  });

  it("rejects when the mint cannot be inspected", () => {
    expect(run({ mint: null }).reasons).toEqual(["MINT_CHECK_UNAVAILABLE"]);
  });

  it("rejects decimals that disagree with on-chain data", () => {
    expect(run({ mint: inspectMint(mintAccount(TOKEN_PROGRAM, undefined, 6)) }).reasons).toEqual(["DECIMALS_MISMATCH"]);
  });

  it("is amount aware: validates amount and computes notional", () => {
    expect(run({ amountBaseUnits: 0n }).reasons).toEqual(["AMOUNT_INVALID"]);
    expect(run({ amountBaseUnits: -5n }).reasons).toEqual(["AMOUNT_INVALID"]);
    const r = run({ amountBaseUnits: 2_000_000_000n });
    expect(formatDecimal(r.notionalUsd!, 2)).toBe("301.00");
  });

  it("route: not executable rejects", () => {
    expect(run({ route: { executable: false, priceImpactPct: null } }).reasons).toEqual(["ROUTE_NOT_EXECUTABLE"]);
  });

  it("price impact: 0.5 passes, above 0.5 warns, 1 warns, above 1 rejects, unknown rejects", () => {
    const at = (p: string | null) => run({ route: { executable: true, priceImpactPct: p } });
    expect(at("0.5").status).toBe("eligible");
    expect(at("0.5001").status).toBe("eligible_with_warning");
    expect(at("1").status).toBe("eligible_with_warning");
    expect(at("1.0001").reasons).toEqual(["IMPACT_EXCEEDS_MAX"]);
    expect(at(null).reasons).toEqual(["IMPACT_UNKNOWN"]);
  });

  it("never caches a pass as permanent: result depends on supplied snapshot time", () => {
    const m = snap();
    expect(evaluateEligibility({ market: m, mint: okMint, now: NOW }).status).toBe("pending_route");
    expect(evaluateEligibility({ market: m, mint: okMint, now: NOW + 600_000 }).status).toBe("rejected");
  });
});

describe("Token-2022 policy", () => {
  const t22 = (...ext: string[]) => inspectMint(mintAccount(TOKEN_2022_PROGRAM, ext.map((extension) => ({ extension }))));

  it("accepts a classic SPL mint and a metadata only Token-2022 mint", () => {
    expect(okMint.ok).toBe(true);
    expect(t22("metadataPointer", "tokenMetadata").ok).toBe(true);
    expect(t22().ok).toBe(true);
  });

  it.each([
    ["transferFeeConfig", "EXT_TRANSFER_FEE"],
    ["transferHook", "EXT_TRANSFER_HOOK"],
    ["confidentialTransferMint", "EXT_CONFIDENTIAL_TRANSFER"],
    ["nonTransferable", "EXT_NON_TRANSFERABLE"],
    ["permanentDelegate", "EXT_UNSUPPORTED"],
    ["someFutureExtension", "EXT_UNSUPPORTED"],
  ])("rejects %s", (ext, code) => {
    const r = t22("metadataPointer", ext);
    expect(r.ok).toBe(false);
    expect(r.rejections).toEqual([code]);
  });

  it("rejects missing accounts, unknown programs and non mint accounts", () => {
    expect(inspectMint(null).rejections).toEqual(["MINT_NOT_FOUND"]);
    expect(inspectMint({ owner: "11111111111111111111111111111111", data: {} }).rejections).toEqual(["PROGRAM_UNSUPPORTED"]);
    expect(inspectMint({ owner: TOKEN_PROGRAM, data: { parsed: { type: "account", info: {} } } }).rejections).toEqual(["MINT_NOT_A_MINT"]);
    expect(inspectMint({ owner: TOKEN_PROGRAM, data: ["raw", "base64"] }).rejections).toEqual(["MINT_NOT_A_MINT"]);
  });

  it("flows through eligibility as a rejection", () => {
    expect(run({ mint: t22("transferFeeConfig") }).reasons).toEqual(["EXT_TRANSFER_FEE"]);
  });

  it("decimal helper sanity", () => {
    expect(decimal(2)).toBe(2n * 10n ** 18n);
  });
});
