import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { attachEmbeddedSignature, base64ToBytes, EmbeddedTxError, planEmbeddedSigning, signatureBytesFromProvider } from "@/lib/wallet/embedded-tx";
import { buildUsdcTransfer } from "@/lib/solana/transfer";
import { parseTransaction } from "@/lib/solana/transaction";
import { BLOCKHASH, OTHER, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const kp = () => nacl.sign.keyPair();
const addr = (k: nacl.SignKeyPair) => bs58.encode(k.publicKey);
const sign = (k: nacl.SignKeyPair, msg: Uint8Array) => bs58.encode(nacl.sign.detached(msg, k.secretKey));
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

async function transferFor(k: nacl.SignKeyPair) {
  return (
    await buildUsdcTransfer({ sender: addr(k), recipient: OTHER, usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, amountBaseUnits: 1_000_000n, decimals: 6, recentBlockhash: BLOCKHASH, createRecipientAta: false })
  ).transactionBase64;
}

/** A legacy transaction with two required signers (a taker and a maker), like a partially signed JupiterZ order. */
function twoSignerTx(a: nacl.SignKeyPair, b: nacl.SignKeyPair, makerSig: Uint8Array | null) {
  const program = bs58.decode("11111111111111111111111111111111");
  const keys = [a.publicKey, b.publicKey, program];
  const message = Uint8Array.from([2, 0, 1, keys.length, ...keys.flatMap((k) => [...k]), ...bs58.decode(BLOCKHASH), 1, 2, 2, 0, 1, 4, 2, 0, 0, 0]);
  const sigs = new Uint8Array(128);
  if (makerSig) sigs.set(makerSig, 64);
  return { tx: Uint8Array.from([2, ...sigs, ...message]), message };
}

describe("planEmbeddedSigning and attachEmbeddedSignature", () => {
  it("signs a server built USDC transfer without changing its message", async () => {
    const k = kp();
    const original = await transferFor(k);
    const plan = planEmbeddedSigning(original, addr(k));
    const signed = attachEmbeddedSignature(plan, addr(k), sign(k, plan.messageBytes));
    const before = parseTransaction(original);
    const after = parseTransaction(signed);
    expect(Buffer.from(after.messageBytes).equals(Buffer.from(before.messageBytes))).toBe(true);
    expect(nacl.sign.detached.verify(after.messageBytes, after.signatures[0], k.publicKey)).toBe(true);
    // only the signature slot changed
    expect(base64ToBytes(signed).length).toBe(base64ToBytes(original).length);
    expect(Buffer.from(base64ToBytes(signed)).subarray(65).equals(Buffer.from(base64ToBytes(original)).subarray(65))).toBe(true);
  });

  it("puts the signature in the embedded wallet's own slot and keeps another party's signature (partially signed order)", () => {
    const taker = kp();
    const maker = kp();
    const makerSignature = new Uint8Array(64).fill(7);
    const { tx, message } = twoSignerTx(taker, maker, makerSignature);
    const plan = planEmbeddedSigning(b64(tx), addr(taker));
    expect(plan.signatureOffset).toBe(1);
    expect(Buffer.from(plan.messageBytes).equals(Buffer.from(message))).toBe(true);
    const out = base64ToBytes(attachEmbeddedSignature(plan, addr(taker), sign(taker, plan.messageBytes)));
    expect(nacl.sign.detached.verify(message, out.subarray(1, 65), taker.publicKey)).toBe(true);
    expect(Buffer.from(out.subarray(65, 129)).equals(Buffer.from(makerSignature))).toBe(true);
    expect(Buffer.from(out.subarray(129)).equals(Buffer.from(message))).toBe(true);
    // signing as the second signer targets the second slot instead
    expect(planEmbeddedSigning(b64(tx), addr(maker)).signatureOffset).toBe(65);
  });

  it("refuses an address that is not a required signer", async () => {
    const k = kp();
    const tx = await transferFor(k);
    expect(() => planEmbeddedSigning(tx, addr(kp()))).toThrow(EmbeddedTxError);
    expect(() => planEmbeddedSigning(tx, OTHER)).toThrow(/not_a_signer/);
  });

  it("refuses a signature that does not verify for the message and address", async () => {
    const k = kp();
    const other = kp();
    const plan = planEmbeddedSigning(await transferFor(k), addr(k));
    expect(() => attachEmbeddedSignature(plan, addr(k), sign(other, plan.messageBytes))).toThrow(/bad_signature/);
    expect(() => attachEmbeddedSignature(plan, addr(k), sign(k, new Uint8Array([1, 2, 3])))).toThrow(/bad_signature/);
    expect(() => attachEmbeddedSignature(plan, addr(k), "not base58 !!")).toThrow(/bad_signature/);
  });

  it("trims a 65 byte provider signature to 64 bytes (Openfort docs) and rejects other lengths", async () => {
    const k = kp();
    const plan = planEmbeddedSigning(await transferFor(k), addr(k));
    const good = nacl.sign.detached(plan.messageBytes, k.secretKey);
    const with65 = bs58.encode(Uint8Array.from([...good, 1]));
    expect(signatureBytesFromProvider(with65)).toHaveLength(64);
    expect(() => attachEmbeddedSignature(plan, addr(k), with65)).not.toThrow();
    expect(() => signatureBytesFromProvider(bs58.encode(new Uint8Array(63)))).toThrow(/bad_signature/);
  });

  it("rejects malformed input", () => {
    for (const bad of ["", "%%%", Buffer.from([1]).toString("base64"), Buffer.from([1, ...new Uint8Array(64)]).toString("base64")]) {
      expect(() => planEmbeddedSigning(bad, OTHER), bad).toThrow(EmbeddedTxError);
    }
  });
});
