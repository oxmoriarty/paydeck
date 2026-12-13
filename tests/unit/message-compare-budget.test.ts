import { describe, expect, it } from "vitest";
import {
  compareOrderedMessage,
  COMPUTE_BUDGET_PROGRAM,
  decodeMessage,
  LIGHTHOUSE_PROGRAM,
  MAX_COMPUTE_UNIT_LIMIT,
  MAX_PRIORITY_FEE_LAMPORTS,
  type DecodedInstruction,
} from "@/lib/solana/message-compare";
import { buildSolTransfer } from "@/lib/solana/transfer";
import { addr, BLOCKHASH, PAYER, RECIPIENT } from "../fixtures/solana";
import { compileMessage, compileV0, identityTables, messageOf, modifiedTx, type V0Spec } from "../fixtures/message";

const sig = new Uint8Array(64).fill(9);
const u32 = (n: number) => Buffer.from(new Uint32Array([n]).buffer).toString("hex");
const u64 = (n: bigint) => Buffer.from(new BigUint64Array([n]).buffer).toString("hex");
const limit = (units: number): DecodedInstruction => ({ programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: `02${u32(units)}` });
const price = (microLamports: bigint): DecodedInstruction => ({ programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: `03${u64(microLamports)}` });
const lighthouse: DecodedInstruction = {
  programId: LIGHTHOUSE_PROGRAM,
  accounts: [
    { key: PAYER, signer: true, writable: true },
    { key: addr(90), signer: false, writable: false },
  ],
  data: "0102",
};

const direct = (over: { lamports?: bigint; recipient?: string; blockhash?: string; memo?: string; references?: string[] } = {}) =>
  buildSolTransfer({ sender: PAYER, recipient: over.recipient ?? RECIPIENT, lamports: over.lamports ?? 1_000_000n, recentBlockhash: over.blockhash ?? BLOCKHASH, extras: { memo: over.memo, references: over.references } }).transactionBase64;
const order = direct();
const cmp = (extra: DecodedInstruction[], opts: { first?: boolean } = {}) => compareOrderedMessage(messageOf(order), messageOf(modifiedTx(order, extra, sig, opts)));

describe("direct transfer: wallet added ComputeBudget (D-46)", () => {
  it("accepts a compute unit limit and price added before the transfer, within the caps", () => {
    expect(cmp([limit(300_000), price(1_000_000n)], { first: true })).toEqual({ kind: "wallet_additions", added: [COMPUTE_BUDGET_PROGRAM] });
  });
  it("accepts a price alone, a limit alone, and ComputeBudget together with Lighthouse", () => {
    expect(cmp([price(50_000n)], { first: true }).kind).toBe("wallet_additions");
    expect(cmp([limit(200_000)], { first: true }).kind).toBe("wallet_additions");
    expect(cmp([limit(200_000), price(100n)], { first: true }).kind).toBe("wallet_additions");
    const both = cmp([limit(200_000), price(100n), lighthouse], { first: true });
    expect(both).toEqual({ kind: "wallet_additions", added: [COMPUTE_BUDGET_PROGRAM, LIGHTHOUSE_PROGRAM] });
  });
  it("accepts the price at exactly the fee cap and refuses one micro lamport per unit more", () => {
    // 200,000 units at the price that yields exactly the cap.
    const atCap = (MAX_PRIORITY_FEE_LAMPORTS * 1_000_000n) / 200_000n;
    expect(cmp([limit(200_000), price(atCap)], { first: true }).kind).toBe("wallet_additions");
    const over = cmp([limit(200_000), price(atCap + 1n)], { first: true });
    expect(over).toMatchObject({ kind: "different", rule: "compute_budget_cap" });
  });
  it("refuses a price above the cap when no limit is given (default units apply)", () => {
    expect(cmp([price(10_000_000_000n)], { first: true })).toMatchObject({ kind: "different", rule: "compute_budget_cap" });
  });
  it("refuses a limit above the protocol maximum", () => {
    expect(cmp([limit(MAX_COMPUTE_UNIT_LIMIT + 1)], { first: true })).toMatchObject({ kind: "different", rule: "compute_budget_cap" });
  });
  it("refuses heap frame, loaded accounts data size, malformed budget data, budget accounts and duplicates", () => {
    const heap: DecodedInstruction = { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: "0100800000" };
    const dataSize: DecodedInstruction = { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: "0440420f00" };
    const short: DecodedInstruction = { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: "0240" };
    const withAccount: DecodedInstruction = { ...limit(100_000), accounts: [{ key: addr(91), signer: false, writable: true }] };
    for (const bad of [heap, dataSize, short, withAccount]) expect(cmp([bad], { first: true }).kind).toBe("different");
    expect(cmp([limit(100_000), limit(200_000)], { first: true })).toMatchObject({ kind: "different", rule: "compute_budget_duplicate" });
    expect(cmp([price(1n), price(2n)], { first: true })).toMatchObject({ kind: "different", rule: "compute_budget_duplicate" });
  });
  it("never accepts a budget addition together with a changed amount or recipient", () => {
    for (const changed of [direct({ lamports: 2_000_000n }), direct({ recipient: addr(55) })]) {
      const signed = modifiedTx(changed, [limit(200_000), price(100n)], sig, { first: true });
      expect(compareOrderedMessage(messageOf(order), messageOf(signed)).kind).toBe("different");
    }
  });
  it("refuses a replaced blockhash even with an allowed budget instruction", () => {
    const signed = modifiedTx(direct({ blockhash: addr(99) }), [limit(200_000)], sig, { first: true });
    expect(compareOrderedMessage(messageOf(order), messageOf(signed))).toMatchObject({ kind: "different", rule: "blockhash" });
  });
  it("refuses a memo added by the wallet and a changed fee payer", () => {
    const memo: DecodedInstruction = { programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", accounts: [], data: "6869" };
    expect(cmp([limit(200_000), memo], { first: true })).toMatchObject({ kind: "different", rule: "program_not_allowed" });
    const decoded = decodeMessage(messageOf(order))!;
    const otherPayer = compileMessage({ feePayer: addr(98), blockhash: BLOCKHASH, instructions: [limit(1), ...decoded.instructions] });
    expect(compareOrderedMessage(messageOf(order), otherPayer).kind).toBe("different");
  });
  it("refuses a reordered ordered instruction (a Solana Pay transfer with a reference and memo)", () => {
    const pay = direct({ references: [addr(70)], memo: "inv 1" });
    const decoded = decodeMessage(messageOf(pay))!;
    const asOrdered = Buffer.from([1, ...new Uint8Array(64), ...compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: decoded.instructions })]).toString("base64");
    const ok = modifiedTx(asOrdered, [limit(200_000), price(100n)], sig, { first: true });
    expect(compareOrderedMessage(messageOf(asOrdered), messageOf(ok)).kind).toBe("wallet_additions");
    const reordered = compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: [limit(200_000), ...[...decoded.instructions].reverse()] });
    expect(compareOrderedMessage(messageOf(asOrdered), reordered).kind).toBe("different");
    const dropped = compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: [limit(200_000), decoded.instructions[0]] });
    expect(compareOrderedMessage(messageOf(asOrdered), dropped).kind).toBe("different");
  });
  it("refuses a changed message version", () => {
    const decoded = decodeMessage(messageOf(order))!;
    const v0: V0Spec = {
      feePayer: PAYER,
      writable: [RECIPIENT],
      readonly: [decoded.instructions[0].programId],
      lookups: [],
      instructions: [limit(200_000), ...decoded.instructions],
      blockhash: BLOCKHASH,
    };
    expect(compareOrderedMessage(messageOf(order), compileV0({ ...v0, readonly: [...v0.readonly, COMPUTE_BUDGET_PROGRAM] }))).toMatchObject({ kind: "different", rule: "version" });
  });
});

describe("aggregator swap: wallet changed ComputeBudget (D-46)", () => {
  const JUP = addr(40);
  const TABLE = addr(43);
  const payerKey = { key: PAYER, signer: true, writable: true };
  const swap: DecodedInstruction = { programId: JUP, accounts: [payerKey, { key: `lut:${TABLE}:1`, signer: false, writable: true }], data: "aabbcc" };
  const spec = (instructions: DecodedInstruction[]): V0Spec => ({ feePayer: PAYER, writable: [], readonly: [JUP, COMPUTE_BUDGET_PROGRAM], lookups: [{ table: TABLE, writable: [1], readonly: [] }], instructions, blockhash: BLOCKHASH });
  const T = identityTables([TABLE]);
  const ordered = compileV0(spec([limit(400_000), price(5_000n), swap]));
  const cmp = (instructions: DecodedInstruction[]) => compareOrderedMessage(ordered, compileV0(spec(instructions)), T);

  it("accepts an overridden limit and price within the caps, with the swap instruction unchanged", () => {
    expect(cmp([limit(600_000), price(20_000n), swap])).toEqual({ kind: "wallet_additions", added: [COMPUTE_BUDGET_PROGRAM] });
  });
  it("accepts a wallet that dropped the price it did not need", () => {
    expect(cmp([limit(400_000), swap]).kind).toBe("wallet_additions");
  });
  it("does not apply the caps to a budget the order itself carried, but still allows Lighthouse on top", () => {
    const rich = [limit(1_000_000), price(100_000_000_000n)];
    const richOrdered = compileV0(spec([...rich, swap]));
    const guard: DecodedInstruction = { programId: LIGHTHOUSE_PROGRAM, accounts: [payerKey], data: "01" };
    const signed = compileV0({ ...spec([...rich, swap, guard]), readonly: [JUP, COMPUTE_BUDGET_PROGRAM, LIGHTHOUSE_PROGRAM] });
    expect(compareOrderedMessage(richOrdered, signed, T)).toEqual({ kind: "wallet_additions", added: [LIGHTHOUSE_PROGRAM] });
    // Changing that budget keeps the cap in force.
    const changed = compileV0({ ...spec([limit(1_000_000), price(100_000_000_001n), swap, guard]), readonly: [JUP, COMPUTE_BUDGET_PROGRAM, LIGHTHOUSE_PROGRAM] });
    expect(compareOrderedMessage(richOrdered, changed, T)).toMatchObject({ kind: "different", rule: "compute_budget_cap" });
  });
  it("refuses an override beyond the caps", () => {
    expect(cmp([limit(400_000), price(100_000_000_000n), swap])).toMatchObject({ kind: "different", rule: "compute_budget_cap" });
    expect(cmp([limit(2_000_000), price(1n), swap])).toMatchObject({ kind: "different", rule: "compute_budget_cap" });
  });
  it("refuses an override combined with a changed swap instruction or a different lookup table index", () => {
    expect(cmp([limit(600_000), price(20_000n), { ...swap, data: "aabbdd" }]).kind).toBe("different");
    const moved = compileV0({ ...spec([limit(600_000), swap]), lookups: [{ table: TABLE, writable: [2], readonly: [] }] });
    expect(compareOrderedMessage(ordered, moved, T).kind).toBe("different");
  });
  it("refuses a changed blockhash on a swap", () => {
    expect(compareOrderedMessage(ordered, compileV0({ ...spec([limit(400_000), price(5_000n), swap]), blockhash: addr(99) }), T)).toMatchObject({ kind: "different", rule: "blockhash" });
  });
  it("identical bytes are still same", () => {
    expect(compareOrderedMessage(ordered, ordered, T)).toEqual({ kind: "same" });
  });
});
