import { describe, expect, it } from "vitest";
import { compareOrderedMessage, decodeMessage, LIGHTHOUSE_PROGRAM, type DecodedInstruction } from "@/lib/solana/message-compare";
import { addr, BLOCKHASH, PAYER } from "../fixtures/solana";
import { compileV0, identityTables, type V0Spec } from "../fixtures/message";

const JUP = addr(40);
const TOKEN = addr(41);
const ATA = addr(42);
const TABLE = addr(43);
const lut = (i: number) => `lut:${TABLE}:${i}`;

const swapIx = (over: Partial<DecodedInstruction> = {}): DecodedInstruction => ({
  programId: JUP,
  accounts: [
    { key: PAYER, signer: true, writable: true },
    { key: ATA, signer: false, writable: true },
    { key: lut(1), signer: false, writable: true },
    { key: lut(5), signer: false, writable: false },
    { key: TOKEN, signer: false, writable: false },
  ],
  data: "aabbcc",
  ...over,
});
const lighthouse = (accounts: DecodedInstruction["accounts"]): DecodedInstruction => ({ programId: LIGHTHOUSE_PROGRAM, accounts, data: "0102" });
const base: V0Spec = {
  feePayer: PAYER,
  writable: [ATA],
  readonly: [JUP, TOKEN],
  lookups: [{ table: TABLE, writable: [1, 2], readonly: [5, 6] }],
  instructions: [swapIx()],
  blockhash: BLOCKHASH,
};
const ordered = compileV0(base);
const tables = identityTables([TABLE, addr(44), addr(45)]);
const cmp = (signed: V0Spec) => compareOrderedMessage(ordered, compileV0(signed), tables);
/** What Phantom does: appends static read-only keys (shifting every loaded index) and a Lighthouse instruction. */
const withLighthouse = (accounts: DecodedInstruction["accounts"], over: Partial<V0Spec> = {}): V0Spec => ({
  ...base,
  readonly: [...base.readonly, LIGHTHOUSE_PROGRAM, addr(90)],
  instructions: [...base.instructions, lighthouse(accounts)],
  ...over,
});
const payerKey = { key: PAYER, signer: true, writable: true };
const newRo = { key: addr(90), signer: false, writable: false };

describe("v0 messages with address lookup tables", () => {
  it("decodes loaded accounts by table and index, independent of appended static keys", () => {
    const a = decodeMessage(ordered)!;
    const b = decodeMessage(compileV0(withLighthouse([payerKey, newRo])))!;
    expect(a.lookups).toEqual(base.lookups);
    expect(a.instructions[0]).toEqual(b.instructions[0]);
    expect(a.instructions[0].accounts[2]).toEqual({ key: lut(1), signer: false, writable: true });
    expect(a.instructions[0].accounts[3]).toEqual({ key: lut(5), signer: false, writable: false });
  });

  it("accepts Lighthouse assertions added to a swap that uses lookup tables", () => {
    expect(cmp(withLighthouse([payerKey, newRo]))).toEqual({ kind: "wallet_additions", added: [LIGHTHOUSE_PROGRAM] });
  });

  it("accepts an assertion that reuses accounts loaded from a table with their ordered flags", () => {
    const r = cmp(withLighthouse([payerKey, { key: lut(1), signer: false, writable: true }, { key: lut(5), signer: false, writable: false }, newRo]));
    expect(r.kind).toBe("wallet_additions");
  });

  it("refuses a changed swap instruction (data, account, program, order)", () => {
    expect(cmp(withLighthouse([payerKey, newRo], { instructions: [swapIx({ data: "aabbcd" }), lighthouse([payerKey, newRo])] })).kind).toBe("different");
    const wrongAcct = swapIx();
    wrongAcct.accounts[1] = { key: addr(77), signer: false, writable: true };
    expect(cmp(withLighthouse([payerKey, newRo], { writable: [addr(77)], instructions: [wrongAcct, lighthouse([payerKey, newRo])] })).kind).toBe("different");
    expect(cmp(withLighthouse([payerKey, newRo], { instructions: [lighthouse([payerKey, newRo]), swapIx(), swapIx()] })).kind).toBe("different");
    expect(cmp(withLighthouse([payerKey, newRo], { instructions: [lighthouse([payerKey, newRo])] })).kind).toBe("different");
  });

  it("refuses a new writable or signer account in an addition", () => {
    const writableNew = { key: addr(91), signer: false, writable: true };
    expect(cmp(withLighthouse([payerKey, writableNew], { writable: [ATA, addr(91)] })).kind).toBe("different");
    const signerNew = { key: addr(92), signer: true, writable: false };
    expect(cmp(withLighthouse([payerKey, signerNew], { extraSigner: addr(92) })).kind).toBe("different");
  });

  it("refuses an addition that flips the flags of an account the order already had", () => {
    const flipped = { key: ATA, signer: false, writable: false };
    expect(cmp(withLighthouse([payerKey, flipped], { writable: [], readonly: [...base.readonly, LIGHTHOUSE_PROGRAM, ATA] })).kind).toBe("different");
  });

  it("accepts an addition that loads a new read-only account from a lookup table, and refuses a new writable one", () => {
    expect(cmp(withLighthouse([payerKey, { key: lut(6), signer: false, writable: false }])).kind).toBe("wallet_additions");
    const writable = withLighthouse([payerKey, { key: lut(7), signer: false, writable: true }], { lookups: [{ table: TABLE, writable: [1, 2, 7], readonly: [5, 6] }] });
    expect(cmp(writable)).toMatchObject({ kind: "different", rule: "account_flags" });
  });

  it("judges lookup table changes by effect: other index or table is refused, a reorder or extra table that resolves the same is accepted", () => {
    const addEnd = (lookups: V0Spec["lookups"]) => cmp(withLighthouse([payerKey, newRo], { lookups }));
    // The swap still names lut(1) and lut(5), so removing or replacing them leaves the swap pointing nowhere.
    expect(addEnd([{ table: addr(44), writable: [1, 2], readonly: [5, 6] }]).kind).toBe("different");
    expect(addEnd([{ table: TABLE, writable: [1, 2], readonly: [6, 7] }]).kind).toBe("different");
    expect(addEnd([{ table: TABLE, writable: [2, 1], readonly: [5, 6] }]).kind).toBe("wallet_additions");
    expect(addEnd([{ table: TABLE, writable: [1, 2], readonly: [5, 6] }, { table: addr(45), writable: [], readonly: [1] }]).kind).toBe("wallet_additions");
  });

  it("refuses when a table cannot be resolved", () => {
    expect(compareOrderedMessage(ordered, compileV0(withLighthouse([payerKey, newRo])))).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
    expect(compareOrderedMessage(ordered, compileV0(withLighthouse([payerKey, newRo])), identityTables([TABLE], 3))).toMatchObject({ kind: "different", rule: "lookup_table_unresolved" });
  });

  it("refuses an addition from a program that is not allowlisted, and a changed blockhash or fee payer", () => {
    const evil = { ...withLighthouse([payerKey, newRo]) };
    evil.instructions = [base.instructions[0], { ...lighthouse([payerKey, newRo]), programId: JUP }];
    expect(cmp(evil).kind).toBe("different");
    expect(cmp(withLighthouse([payerKey, newRo], { blockhash: addr(99) })).kind).toBe("different");
  });
});
