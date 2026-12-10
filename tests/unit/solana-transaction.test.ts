import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { knownSignature, parseTransaction, signedBy, TxParseError } from "@/lib/solana/transaction";
import { addr, buildTx, BLOCKHASH, PAYER, GAS_PAYER } from "../fixtures/solana";

const sig = new Uint8Array(64).fill(7);

describe("transaction parsing", () => {
  it("parses a v0 transaction: keys, blockhash and an empty signature slot", () => {
    const tx = parseTransaction(buildTx({ keys: [PAYER, addr(2)] }));
    expect(tx.version).toBe(0);
    expect(tx.accountKeys).toEqual([PAYER, addr(2)]);
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    expect(knownSignature(tx)).toBeNull();
    expect(signedBy(tx, PAYER)).toBe(false);
  });

  it("reads the signature when the fee payer has signed", () => {
    const tx = parseTransaction(buildTx({ keys: [PAYER, addr(2)], sigs: [sig] }));
    expect(knownSignature(tx)).toBe(bs58.encode(sig));
    expect(signedBy(tx, PAYER)).toBe(true);
    expect(signedBy(tx, addr(2))).toBe(false);
  });

  it("recognizes a co-signed transaction where the taker is not the fee payer", () => {
    const tx = parseTransaction(buildTx({ keys: [GAS_PAYER, PAYER, addr(2)], numSigs: 2, sigs: [null, sig] }));
    expect(knownSignature(tx)).toBeNull();
    expect(signedBy(tx, PAYER)).toBe(true);
    expect(signedBy(tx, GAS_PAYER)).toBe(false);
  });

  it("supports legacy messages and rejects version 1 and malformed input", () => {
    expect(parseTransaction(buildTx({ keys: [PAYER], version: "legacy" })).version).toBe("legacy");
    expect(() => parseTransaction(buildTx({ keys: [PAYER], version: 1 }))).toThrowError(TxParseError);
    expect(() => parseTransaction("")).toThrowError(TxParseError);
    expect(() => parseTransaction(Buffer.from([1, 2, 3]).toString("base64"))).toThrowError(TxParseError);
    const good = Buffer.from(buildTx({ keys: [PAYER] }), "base64");
    expect(() => parseTransaction(good.subarray(0, good.length - 40).toString("base64"))).toThrowError(TxParseError);
  });
});
