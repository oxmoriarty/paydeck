import { describe, expect, it } from "vitest";
import { compareOrderedMessage, COMPUTE_BUDGET_PROGRAM, decodeMessage, LIGHTHOUSE_PROGRAM, type DecodedInstruction } from "@/lib/solana/message-compare";
import { buildSolTransfer, SYSTEM_PROGRAM } from "@/lib/solana/transfer";
import { addr, BLOCKHASH, PAYER, RECIPIENT } from "../fixtures/solana";
import { compileMessage, messageOf, modifiedTx } from "../fixtures/message";

const sig = new Uint8Array(64).fill(9);
const order = (extras?: Parameters<typeof buildSolTransfer>[0]["extras"]) => buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 1_000_000n, recentBlockhash: BLOCKHASH, extras }).transactionBase64;

/** A Lighthouse style assertion: reads the payer account (already in the order) and a new read-only account. */
const assertion = (over: Partial<DecodedInstruction> = {}): DecodedInstruction => ({
  programId: LIGHTHOUSE_PROGRAM,
  accounts: [
    { key: PAYER, signer: true, writable: true },
    { key: addr(90), signer: false, writable: false },
  ],
  data: "0102030405",
  ...over,
});

describe("decodeMessage", () => {
  it("decodes the server built transfer and recompiles to identical bytes", () => {
    const tx = order();
    const m = decodeMessage(messageOf(tx));
    expect(m?.instructions).toHaveLength(1);
    expect(m?.instructions[0].programId).toBe(SYSTEM_PROGRAM);
    expect(m?.feePayer).toBe(PAYER);
    expect(Buffer.from(compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: m!.instructions })).equals(Buffer.from(messageOf(tx)))).toBe(true);
  });
  it("returns null for truncated input", () => {
    const bytes = messageOf(order());
    expect(decodeMessage(bytes.subarray(0, bytes.length - 3))).toBeNull();
    expect(decodeMessage(new Uint8Array())).toBeNull();
  });
});

describe("compareOrderedMessage", () => {
  it("same bytes", () => {
    const tx = order();
    expect(compareOrderedMessage(messageOf(tx), messageOf(tx))).toEqual({ kind: "same" });
  });

  it("accepts read-only Lighthouse assertions appended after the transfer, with re-indexed keys", () => {
    const tx = order();
    const signed = modifiedTx(tx, [assertion()], sig);
    expect(compareOrderedMessage(messageOf(tx), messageOf(signed))).toEqual({ kind: "wallet_additions", added: [LIGHTHOUSE_PROGRAM] });
  });

  it("accepts the assertion before the transfer and keeps references and a memo", () => {
    const tx = order({ references: [addr(70)], memo: "inv 1" });
    const decoded = decodeMessage(messageOf(tx))!;
    // Recompiling groups keys differently from the server, so compare against the recompiled order's own bytes.
    const base = Buffer.from([1, ...new Uint8Array(64), ...compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: decoded.instructions })]).toString("base64");
    const signed = modifiedTx(base, [assertion()], sig, { first: true });
    expect(compareOrderedMessage(messageOf(base), messageOf(signed)).kind).toBe("wallet_additions");
  });

  it("refuses a changed amount", () => {
    const tx = order();
    const other = buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 2_000_000n, recentBlockhash: BLOCKHASH }).transactionBase64;
    expect(compareOrderedMessage(messageOf(tx), messageOf(other)).kind).toBe("different");
    const withAssertion = modifiedTx(other, [assertion()], sig);
    expect(compareOrderedMessage(messageOf(tx), messageOf(withAssertion)).kind).toBe("different");
  });

  it("refuses a changed recipient", () => {
    const tx = order();
    const other = buildSolTransfer({ sender: PAYER, recipient: addr(55), lamports: 1_000_000n, recentBlockhash: BLOCKHASH }).transactionBase64;
    expect(compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(other, [assertion()], sig))).kind).toBe("different");
  });

  it("refuses an added instruction from a program that is not allowlisted", () => {
    const tx = order();
    const evil = assertion({ programId: addr(91) });
    const r = compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(tx, [evil], sig)));
    expect(r.kind).toBe("different");
    expect(r.kind === "different" && r.summary).toContain("not allowed");
  });

  it("refuses an extra System Program transfer and a ComputeBudget instruction that is not a limit or a price", () => {
    const tx = order();
    const drain: DecodedInstruction = { programId: SYSTEM_PROGRAM, accounts: [{ key: PAYER, signer: true, writable: true }, { key: addr(92), signer: false, writable: true }], data: "020000000100000000000000" };
    expect(compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(tx, [drain], sig))).kind).toBe("different");
    const budget: DecodedInstruction = { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: "0100800000" /* RequestHeapFrame */ };
    expect(compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(tx, [budget], sig))).kind).toBe("different");
  });

  it("refuses a Lighthouse instruction that writes a new account or needs a new signer", () => {
    const tx = order();
    const writes = assertion({ accounts: [{ key: addr(93), signer: false, writable: true }] });
    expect(compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(tx, [writes], sig))).kind).toBe("different");
    const signs = assertion({ accounts: [{ key: addr(94), signer: true, writable: false }] });
    expect(compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(tx, [signs], sig))).kind).toBe("different");
  });

  it("refuses an added instruction that makes an ordered read-only account writable", () => {
    const tx = order({ references: [addr(70)] });
    const decoded = decodeMessage(messageOf(tx))!;
    const base = Buffer.from([1, ...new Uint8Array(64), ...compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: decoded.instructions })]).toString("base64");
    const flip = assertion({ accounts: [{ key: addr(70), signer: false, writable: true }] });
    // The compiled message now has the reference writable, so the ordered transfer instruction also differs in flags.
    expect(compareOrderedMessage(messageOf(base), messageOf(modifiedTx(base, [flip], sig))).kind).toBe("different");
  });

  it("refuses a different blockhash, a different fee payer and a removed instruction", () => {
    const tx = order();
    const decoded = decodeMessage(messageOf(tx))!;
    const bh = compileMessage({ feePayer: PAYER, blockhash: addr(99), instructions: [...decoded.instructions, assertion()] });
    expect(compareOrderedMessage(messageOf(tx), bh).kind).toBe("different");
    const payer = compileMessage({ feePayer: addr(98), blockhash: BLOCKHASH, instructions: [...decoded.instructions, assertion({ accounts: [] })] });
    expect(compareOrderedMessage(messageOf(tx), payer).kind).toBe("different");
    const removed = compileMessage({ feePayer: PAYER, blockhash: BLOCKHASH, instructions: [assertion()] });
    expect(compareOrderedMessage(messageOf(tx), removed).kind).toBe("different");
  });

  it("summaries hold program ids and counts only", () => {
    const tx = order();
    const r = compareOrderedMessage(messageOf(tx), messageOf(modifiedTx(tx, [assertion({ programId: addr(91) })], sig)));
    expect(r.kind === "different" && r.summary).not.toContain(RECIPIENT);
    expect(r.kind === "different" && r.summary).not.toContain("0102030405");
  });
});
