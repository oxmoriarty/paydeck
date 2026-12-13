/**
 * D-47: messages are compared by effect after resolving address lookup tables to real addresses. Fixtures here use real
 * table contents (the `tables` map stands for what the server reads from the chain), so a wallet that repacks the tables
 * can be tested against an ordered message that was packed differently. No real keys or funds.
 */
import { describe, expect, it } from "vitest";
import { compareOrderedMessage, compareOrderedMessageWithTables, COMPUTE_BUDGET_PROGRAM, LIGHTHOUSE_PROGRAM, type DecodedInstruction } from "@/lib/solana/message-compare";
import { ASSOCIATED_TOKEN_PROGRAM } from "@/lib/solana/ata";
import { parseLookupTableData } from "@/lib/solana/rpc";
import bs58 from "bs58";
import { addr, BLOCKHASH, PAYER, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { compileV0, type V0Spec } from "../fixtures/message";

const SYSTEM = "11111111111111111111111111111111";
const JUP = addr(40);
const USDC_ATA = addr(50);
const WSOL_ATA = addr(51);
const POOL_A = addr(52); // writable
const POOL_B = addr(53); // writable
const POOL_C = addr(54); // read-only
const T1 = addr(60);
const T2 = addr(61);
const T3 = addr(62);

/** What the chain holds. T1 is the table the order used, T2 and T3 are tables a wallet may repack into. */
const tables = new Map<string, string[]>([
  [T1, [addr(70), POOL_A, POOL_B, POOL_C, USDC, addr(71)]],
  [T2, [POOL_C, addr(72), USDC, POOL_B, POOL_A]],
  [T3, [addr(73), addr(74), addr(75)]],
]);

const payerKey = { key: PAYER, signer: true, writable: true };
const w = (key: string) => ({ key, signer: false, writable: true });
const r = (key: string) => ({ key, signer: false, writable: false });
const u32 = (n: number) => Buffer.from(new Uint32Array([n]).buffer).toString("hex");
const u64 = (n: bigint) => Buffer.from(new BigUint64Array([n]).buffer).toString("hex");
const limit = (units: number): DecodedInstruction => ({ programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: `02${u32(units)}` });
const price = (n: bigint): DecodedInstruction => ({ programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: `03${u64(n)}` });
/** Associated token account create (idempotent, data byte 1), as Jupiter adds for the output token. */
const ataCreate: DecodedInstruction = { programId: ASSOCIATED_TOKEN_PROGRAM, accounts: [payerKey, w(USDC_ATA), r(PAYER), r(USDC), r(SYSTEM), r(TOKEN_PROGRAM)], data: "01" };
const wrap: DecodedInstruction = { programId: SYSTEM, accounts: [payerKey, w(WSOL_ATA)], data: "0200000040420f0000000000" };
const syncNative: DecodedInstruction = { programId: TOKEN_PROGRAM, accounts: [w(WSOL_ATA)], data: "11" };
const swap: DecodedInstruction = { programId: JUP, accounts: [payerKey, w(WSOL_ATA), w(USDC_ATA), w(POOL_A), w(POOL_B), r(POOL_C), r(USDC), r(TOKEN_PROGRAM)], data: "e517cb977ae3ad2a0102" };
const close: DecodedInstruction = { programId: TOKEN_PROGRAM, accounts: [w(WSOL_ATA), w(PAYER), payerKey], data: "09" };
const lighthouse = (accounts: DecodedInstruction["accounts"], data = "0102"): DecodedInstruction => ({ programId: LIGHTHOUSE_PROGRAM, accounts, data });

/** The logged shape: 8 instructions (ComputeBudget x2, ATA create, wrap, sync, swap, close, then one more token instruction). */
const closeAgain: DecodedInstruction = { programId: TOKEN_PROGRAM, accounts: [w(USDC_ATA), w(PAYER), payerKey], data: "0a" };
const orderedIx = [limit(1_400_000), price(1_000n), ataCreate, wrap, syncNative, swap, close, closeAgain];

const orderedSpec: V0Spec = {
  feePayer: PAYER,
  writable: [USDC_ATA, WSOL_ATA],
  readonly: [SYSTEM, TOKEN_PROGRAM, ASSOCIATED_TOKEN_PROGRAM, JUP, COMPUTE_BUDGET_PROGRAM],
  lookups: [{ table: T1, writable: [1, 2], readonly: [3, 4] }],
  instructions: orderedIx,
  blockhash: BLOCKHASH,
};
const ordered = compileV0(orderedSpec, tables);
const sign = (spec: V0Spec) => compileV0(spec, tables);
const cmp = (spec: V0Spec) => compareOrderedMessage(ordered, sign(spec), tables);

/** Phantom style: same instructions, two Lighthouse assertions added, and the tables repacked. */
const repacked = (over: Partial<V0Spec> = {}): V0Spec => ({
  ...orderedSpec,
  // USDC moved from the table to a static key, the pool accounts now come from T2 in a different order.
  readonly: [...orderedSpec.readonly, LIGHTHOUSE_PROGRAM, USDC],
  lookups: [{ table: T2, writable: [3, 4], readonly: [0] }],
  instructions: [...orderedIx, lighthouse([payerKey, r(USDC)]), lighthouse([payerKey, w(USDC_ATA)], "0304")],
  ...over,
});

describe("lookup tables resolved by effect (D-47)", () => {
  it("accepts the logged shape: 8 ordered instructions, 2 added, tables repacked", () => {
    expect(orderedIx).toHaveLength(8);
    expect(repacked().instructions).toHaveLength(10);
    expect(cmp(repacked())).toEqual({ kind: "wallet_additions", added: [LIGHTHOUSE_PROGRAM] });
  });

  it("accepts repacked tables with an identical effect and no added instruction, as a modified message", () => {
    const sameInstructions = repacked({ instructions: orderedIx, readonly: orderedSpec.readonly, lookups: [{ table: T2, writable: [3, 4], readonly: [0, 2] }] });
    expect(cmp(sameInstructions)).toEqual({ kind: "wallet_additions", added: [] });
  });

  it("accepts an account moved from a table to the static keys", () => {
    const moved = repacked({ writable: [...orderedSpec.writable, POOL_A], lookups: [{ table: T1, writable: [2], readonly: [3] }] });
    expect(cmp(moved).kind).toBe("wallet_additions");
  });

  it("accepts an extra table that only Lighthouse uses, with read-only accounts", () => {
    const extra = repacked({
      lookups: [...orderedSpec.lookups, { table: T3, writable: [], readonly: [0, 1] }],
      readonly: [...orderedSpec.readonly, LIGHTHOUSE_PROGRAM],
      instructions: [...orderedIx, lighthouse([payerKey, r(addr(73)), r(addr(74))])],
    });
    expect(cmp(extra)).toEqual({ kind: "wallet_additions", added: [LIGHTHOUSE_PROGRAM] });
  });

  it("refuses a swap whose table entry resolves to a different address", () => {
    const evil = new Map(tables);
    evil.set(T2, [POOL_C, addr(72), USDC, addr(99), POOL_A]); // index 3 (a writable swap account) now points elsewhere
    const out = compareOrderedMessage(ordered, compileV0(repacked(), tables), evil);
    expect(out).toMatchObject({ kind: "different" });
  });

  it("refuses an ordered account made writable", () => {
    const flipped = repacked({
      readonly: [...orderedSpec.readonly, LIGHTHOUSE_PROGRAM],
      lookups: [{ table: T1, writable: [1, 2, 3], readonly: [4] }],
      instructions: [...orderedIx.slice(0, 5), { ...swap, accounts: swap.accounts.map((a) => (a.key === POOL_C ? w(POOL_C) : a)) }, ...orderedIx.slice(6), lighthouse([payerKey])],
    });
    expect(cmp(flipped).kind).toBe("different");
  });

  it("refuses a new writable account, even when no instruction uses it", () => {
    const unused = repacked({ lookups: [{ table: T2, writable: [3, 4, 1], readonly: [0] }] });
    expect(cmp(unused)).toMatchObject({ kind: "different", rule: "account_flags" });
    const used = repacked({ writable: [...orderedSpec.writable, addr(80)], instructions: [...orderedIx, lighthouse([payerKey, w(addr(80))])] });
    expect(cmp(used)).toMatchObject({ kind: "different", rule: "account_flags" });
  });

  it("refuses an account that gained a signer flag", () => {
    const signer = repacked({ extraSigner: addr(81), instructions: [...orderedIx, lighthouse([payerKey, { key: addr(81), signer: true, writable: false }])] });
    expect(cmp(signer).kind).toBe("different");
  });

  it("refuses an added ATA creation or any program that is not allowlisted, and names it", () => {
    const sneaky: DecodedInstruction = { ...ataCreate, accounts: [payerKey, r(addr(82)), r(addr(83)), r(USDC), r(SYSTEM), r(TOKEN_PROGRAM)] };
    const bad = repacked({
      readonly: [...orderedSpec.readonly, LIGHTHOUSE_PROGRAM, USDC, addr(82), addr(83)],
      instructions: [...orderedIx, sneaky],
    });
    const out = cmp(bad);
    expect(out).toMatchObject({ kind: "different" });
    expect(out).toMatchObject({ kind: "different", rule: "program_not_allowed" });
    expect(out.kind === "different" && out.summary).toContain("added program ATok.. not allowed");
  });

  it("refuses when the ordered ATA create is removed or changed, naming the instruction", () => {
    const changed = repacked({ instructions: orderedIx.map((ix) => (ix === ataCreate ? { ...ataCreate, accounts: ataCreate.accounts.map((a, i) => (i === 2 ? r(addr(84)) : a)) } : ix)).concat([lighthouse([payerKey, r(USDC)])]), readonly: [...orderedSpec.readonly, LIGHTHOUSE_PROGRAM, USDC, addr(84)] });
    const out = cmp(changed);
    expect(out).toMatchObject({ kind: "different", rule: "ordered_instruction" });
    expect(out.kind === "different" && out.summary).toContain("account 2 address changed");
    const removed = repacked({ instructions: [...orderedIx.filter((ix) => ix !== ataCreate), lighthouse([payerKey, r(USDC)])] });
    expect(cmp(removed).kind).toBe("different");
  });

  it("refuses an unresolvable table, a missing table and an index out of range", () => {
    expect(compareOrderedMessage(ordered, sign(repacked()), new Map())).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
    const noT2 = new Map(tables);
    noT2.delete(T2);
    expect(compareOrderedMessage(ordered, sign(repacked()), noT2)).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
    const short = new Map(tables);
    short.set(T2, [POOL_C]);
    const out = compareOrderedMessage(ordered, sign(repacked()), short);
    expect(out).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
    expect(out.kind === "different" && out.summary).toContain("out of range");
  });

  it("does not print full addresses of accounts or tables in the diff", () => {
    const out = compareOrderedMessage(ordered, sign(repacked()), new Map());
    expect(out.kind === "different" && out.summary).not.toContain(T1);
    expect(out.kind === "different" && out.summary).not.toContain(T2);
  });
});

describe("compareOrderedMessageWithTables", () => {
  it("fetches each table once and accepts the logged shape", async () => {
    const calls: string[] = [];
    const out = await compareOrderedMessageWithTables(ordered, sign(repacked()), async (a) => {
      calls.push(a);
      return tables.get(a) ?? null;
    });
    expect(out.kind).toBe("wallet_additions");
    expect([...calls].sort()).toEqual([T1, T2].sort());
  });

  it("refuses when the loader returns null or throws, and fetches nothing for identical bytes", async () => {
    expect(await compareOrderedMessageWithTables(ordered, sign(repacked()), async () => null)).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
    expect(await compareOrderedMessageWithTables(ordered, sign(repacked()), async () => { throw new Error("rpc down"); })).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
    expect(await compareOrderedMessageWithTables(ordered, ordered, async () => { throw new Error("must not be called"); })).toEqual({ kind: "same" });
  });
});

describe("parseLookupTableData", () => {
  const account = (type: number, keys: string[], extra = 0) => {
    const head = new Uint8Array(56);
    new DataView(head.buffer).setUint32(0, type, true);
    return Uint8Array.from([...head, ...keys.flatMap((k) => [...bs58.decode(k)]), ...new Array(extra).fill(0)]);
  };
  it("reads the addresses after the 56 byte header", () => {
    expect(parseLookupTableData(account(1, [addr(1), addr(2)]))).toEqual([addr(1), addr(2)]);
  });
  it("rejects an uninitialized type, a short header and a ragged length", () => {
    expect(parseLookupTableData(account(0, [addr(1)]))).toBeNull();
    expect(parseLookupTableData(new Uint8Array(10))).toBeNull();
    expect(parseLookupTableData(account(1, [addr(1)], 5))).toBeNull();
  });
});
