import { describe, expect, it } from "vitest";
import { applyTransferFeePolicy, inspectMint, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import {
  effectiveTransferFee,
  grossAmountForNet,
  parseTransferFeeSchedule,
  parseTransferFeeSupport,
  transferFeeOf,
  transferFeeSupportFromEnv,
  type TransferFeeSchedule,
} from "@/lib/solana/transfer-fee";
import { checkPayments } from "@/lib/config-check";

const entry = (epoch: number, bps: number, max: string | number) => ({ epoch, transferFeeBasisPoints: bps, maximumFee: max });
const state = (older = entry(0, 100, "1000000"), newer = entry(0, 100, "1000000")) => ({ olderTransferFee: older, newerTransferFee: newer });
const schedule = (older: { epoch: bigint; bps: number; maximumFee: bigint }, newer: { epoch: bigint; bps: number; maximumFee: bigint }): TransferFeeSchedule => ({ older, newer });

describe("transferFeeOf (Token-2022 formula)", () => {
  it("rounds the rate applied to the amount UP", () => {
    expect(transferFeeOf(1n, { bps: 1, maximumFee: 10n ** 9n })).toBe(1n); // 0.0001 rounds up to 1
    expect(transferFeeOf(10_000n, { bps: 1, maximumFee: 10n ** 9n })).toBe(1n);
    expect(transferFeeOf(10_001n, { bps: 1, maximumFee: 10n ** 9n })).toBe(2n);
    expect(transferFeeOf(1_000_000n, { bps: 50, maximumFee: 10n ** 9n })).toBe(5_000n);
    expect(transferFeeOf(999_999n, { bps: 50, maximumFee: 10n ** 9n })).toBe(5_000n);
  });
  it("is capped at the maximum fee", () => {
    expect(transferFeeOf(10n ** 12n, { bps: 100, maximumFee: 5_000n })).toBe(5_000n);
    expect(transferFeeOf(100_000n, { bps: 100, maximumFee: 5_000n })).toBe(1_000n);
  });
  it("is zero for a zero rate and for a zero amount", () => {
    expect(transferFeeOf(10n ** 12n, { bps: 0, maximumFee: 5_000n })).toBe(0n);
    expect(transferFeeOf(0n, { bps: 100, maximumFee: 5_000n })).toBe(0n);
  });
  it("a zero cap means no fee even with a rate", () => {
    expect(transferFeeOf(10n ** 6n, { bps: 100, maximumFee: 0n })).toBe(0n);
  });
});

describe("effectiveTransferFee (epoch handling)", () => {
  const s = schedule({ epoch: 0n, bps: 100, maximumFee: 1_000n }, { epoch: 500n, bps: 300, maximumFee: 9_000n });
  it("uses the older fee well before the change", () => {
    expect(effectiveTransferFee(s, 400n)).toEqual({ bps: 100, maximumFee: 1_000n });
  });
  it("uses the higher rate and cap of both when the change is the next epoch", () => {
    expect(effectiveTransferFee(s, 499n)).toEqual({ bps: 300, maximumFee: 9_000n });
    const down = schedule({ epoch: 0n, bps: 300, maximumFee: 9_000n }, { epoch: 500n, bps: 100, maximumFee: 1_000n });
    expect(effectiveTransferFee(down, 499n)).toEqual({ bps: 300, maximumFee: 9_000n });
  });
  it("uses the newer fee from its epoch on, even when lower", () => {
    const down = schedule({ epoch: 0n, bps: 300, maximumFee: 9_000n }, { epoch: 500n, bps: 100, maximumFee: 1_000n });
    expect(effectiveTransferFee(down, 500n)).toEqual({ bps: 100, maximumFee: 1_000n });
    expect(effectiveTransferFee(down, 900n)).toEqual({ bps: 100, maximumFee: 1_000n });
  });
});

describe("grossAmountForNet (fee added on top)", () => {
  const cases: [bigint, { bps: number; maximumFee: bigint }][] = [
    [1_000_000n, { bps: 100, maximumFee: 10n ** 9n }],
    [1n, { bps: 100, maximumFee: 10n ** 9n }],
    [999_999n, { bps: 37, maximumFee: 10n ** 9n }],
    [10n ** 12n, { bps: 100, maximumFee: 5_000n }],
    [123_456_789n, { bps: 9_999, maximumFee: 10n ** 12n }],
    [5n, { bps: 10_000, maximumFee: 7n }],
    [42n, { bps: 0, maximumFee: 7n }],
  ];
  it.each(cases)("net %s with %o: the net is left after the fee and one unit less is not enough", (net, fee) => {
    const g = grossAmountForNet(net, fee) as bigint;
    expect(g).not.toBeNull();
    expect(g - transferFeeOf(g, fee)).toBeGreaterThanOrEqual(net);
    if (g > net) expect(g - 1n - transferFeeOf(g - 1n, fee)).toBeLessThan(net);
  });
  it("adds exactly the cap once the cap applies", () => {
    expect(grossAmountForNet(10n ** 12n, { bps: 100, maximumFee: 5_000n })).toBe(10n ** 12n + 5_000n);
  });
  it("refuses an amount that cannot be represented", () => {
    expect(grossAmountForNet(0xffff_ffff_ffff_ffffn, { bps: 100, maximumFee: 10n ** 9n })).toBeNull();
    expect(grossAmountForNet(0n, { bps: 100, maximumFee: 1n })).toBeNull();
  });
});

describe("parseTransferFeeSchedule", () => {
  it("reads both entries with their epochs", () => {
    expect(parseTransferFeeSchedule(state(entry(1, 50, "100"), entry(9, 80, 200)))).toEqual({
      older: { epoch: 1n, bps: 50, maximumFee: 100n },
      newer: { epoch: 9n, bps: 80, maximumFee: 200n },
    });
  });
  it.each([
    ["no state", undefined],
    ["a missing newer entry", { olderTransferFee: entry(0, 1, "1") }],
    ["a missing epoch", state({ transferFeeBasisPoints: 1, maximumFee: "1" } as never)],
    ["an out of range rate", state(entry(0, 10_001, "1"))],
    ["a fractional rate", state(entry(0, 1.5, "1"))],
    ["a non numeric cap", state(entry(0, 1, "abc"))],
    ["a negative cap", state(entry(0, 1, -1))],
  ])("returns null for %s", (_n, v) => {
    expect(parseTransferFeeSchedule(v)).toBeNull();
  });
});

describe("mint inspection: program and fee extension", () => {
  const acct = (owner: string, extensions?: unknown[]) => ({ owner, data: { parsed: { type: "mint", info: { decimals: 6, isInitialized: true, ...(extensions ? { extensions } : {}) } } } });
  it("a standard Token program mint has no fee step", () => {
    const r = inspectMint(acct(TOKEN_PROGRAM));
    expect(r).toMatchObject({ ok: true, program: "token", transferFee: null, transferFeeSchedule: null });
  });
  it("a Token-2022 mint with a fee exposes the full schedule", () => {
    const r = inspectMint(acct(TOKEN_2022_PROGRAM, [{ extension: "transferFeeConfig", state: state(entry(0, 100, "5"), entry(7, 200, "9")) }]));
    expect(r.ok).toBe(true);
    expect(r.transferFeeSchedule).toEqual({ older: { epoch: 0n, bps: 100, maximumFee: 5n }, newer: { epoch: 7n, bps: 200, maximumFee: 9n } });
  });
  it("an unreadable fee config stays rejected", () => {
    const r = inspectMint(acct(TOKEN_2022_PROGRAM, [{ extension: "transferFeeConfig", state: { olderTransferFee: {} } }]));
    expect(r.ok).toBe(false);
    expect(r.rejections).toContain("EXT_TRANSFER_FEE");
  });
  it("an unknown owner is never treated as standard", () => {
    expect(inspectMint(acct("SomeOtherProgram1111111111111111111111111111"))).toMatchObject({ ok: false, rejections: ["PROGRAM_UNSUPPORTED"] });
  });
});

describe("single setting TOKEN_2022_TRANSFER_FEE_SUPPORT (default off)", () => {
  const feeMint = inspectMint({ owner: TOKEN_2022_PROGRAM, data: { parsed: { type: "mint", info: { decimals: 6, isInitialized: true, extensions: [{ extension: "transferFeeConfig", state: state() }] } } } });
  it("off rejects a fee token as unsupported and drops the fee data", () => {
    expect(feeMint.ok).toBe(true);
    const r = applyTransferFeePolicy(feeMint, false);
    expect(r).toMatchObject({ ok: false, rejections: ["EXT_TRANSFER_FEE"], transferFee: null, transferFeeSchedule: null });
  });
  it("on keeps the fee token", () => {
    expect(applyTransferFeePolicy(feeMint, true)).toBe(feeMint);
  });
  it("never touches a token without the extension", () => {
    const plain = inspectMint({ owner: TOKEN_PROGRAM, data: { parsed: { type: "mint", info: { decimals: 6, isInitialized: true } } } });
    expect(applyTransferFeePolicy(plain, false)).toBe(plain);
  });
  it("parses the setting strictly: unset and empty are off, only true or false are valid", () => {
    expect(parseTransferFeeSupport(undefined)).toBe(false);
    expect(parseTransferFeeSupport("")).toBe(false);
    expect(parseTransferFeeSupport("false")).toBe(false);
    expect(parseTransferFeeSupport("true")).toBe(true);
    expect(() => parseTransferFeeSupport("yes")).toThrow();
    expect(transferFeeSupportFromEnv("yes")).toBe(false);
    expect(transferFeeSupportFromEnv("true")).toBe(true);
  });
  it("is covered by the configuration check without printing values", () => {
    const env = { SOLANA_USDC_MINT: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOLANA_USDC_TOKEN_PROGRAM: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" };
    expect(checkPayments(env).ok).toBe(true);
    expect(checkPayments({ ...env, TOKEN_2022_TRANSFER_FEE_SUPPORT: "true" }).ok).toBe(true);
    const bad = checkPayments({ ...env, TOKEN_2022_TRANSFER_FEE_SUPPORT: "maybe" });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain("maybe");
  });
});
