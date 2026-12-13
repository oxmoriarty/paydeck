import bs58 from "bs58";
import nacl from "tweetnacl";

/**
 * Sign-only support for embedded wallets. Openfort signs the transaction MESSAGE bytes and returns one Ed25519 signature.
 * Paydeck keeps building every transaction on the server. These helpers cut the message out of the server built
 * transaction, and put the returned signature into the slot of the embedded wallet's address WITHOUT changing the message
 * or any other signature slot, so a transaction that already carries another party's signature (a partially signed
 * Jupiter order) stays valid. Pure and browser safe: no Buffer, no server imports.
 */
export class EmbeddedTxError extends Error {
  constructor(public code: "malformed" | "not_a_signer" | "bad_signature") {
    super(code);
    this.name = "EmbeddedTxError";
  }
}

export const WRONG_SIGNER_TEXT = "This payment could not be signed by your Paydeck wallet. Nothing was sent.";

function readCompactU16(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const b = bytes[offset + i];
    if (b === undefined) throw new EmbeddedTxError("malformed");
    value |= (b & 0x7f) << (7 * i);
    if ((b & 0x80) === 0) return { value, next: offset + i + 1 };
  }
  throw new EmbeddedTxError("malformed");
}

export function base64ToBytes(b64: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new EmbeddedTxError("malformed");
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export interface SigningPlan {
  /** The serialized message. This is what the wallet signs. */
  messageBytes: Uint8Array;
  /** Byte offset of the signature slot that belongs to the signer address. */
  signatureOffset: number;
  /** The whole transaction as received. */
  bytes: Uint8Array;
}

/** Finds the message and the signer's signature slot. The signer must be one of the required signers. */
export function planEmbeddedSigning(transactionBase64: string, signerAddress: string): SigningPlan {
  const bytes = base64ToBytes(transactionBase64);
  if (bytes.length === 0 || bytes.length > 4096) throw new EmbeddedTxError("malformed");
  const sigCount = readCompactU16(bytes, 0);
  const messageStart = sigCount.next + 64 * sigCount.value;
  if (messageStart >= bytes.length) throw new EmbeddedTxError("malformed");
  let offset = messageStart;
  if (bytes[offset] & 0x80) {
    // Versioned message: only version 0 exists for Paydeck's transactions.
    if ((bytes[offset] & 0x7f) !== 0) throw new EmbeddedTxError("malformed");
    offset += 1;
  }
  if (offset + 3 > bytes.length) throw new EmbeddedTxError("malformed");
  const numRequired = bytes[offset];
  offset += 3;
  const keyCount = readCompactU16(bytes, offset);
  offset = keyCount.next;
  if (numRequired !== sigCount.value || numRequired > keyCount.value || offset + 32 * keyCount.value > bytes.length) throw new EmbeddedTxError("malformed");
  let index = -1;
  for (let i = 0; i < numRequired; i++) {
    if (bs58.encode(bytes.subarray(offset + 32 * i, offset + 32 * (i + 1))) === signerAddress) {
      index = i;
      break;
    }
  }
  if (index < 0) throw new EmbeddedTxError("not_a_signer");
  return { messageBytes: bytes.slice(messageStart), signatureOffset: sigCount.next + 64 * index, bytes };
}

/** Openfort returns the signature base58 encoded and may include a recovery byte (65 bytes). Ed25519 needs the first 64. */
export function signatureBytesFromProvider(signatureBase58: string): Uint8Array {
  let sig: Uint8Array;
  try {
    sig = bs58.decode(signatureBase58);
  } catch {
    throw new EmbeddedTxError("bad_signature");
  }
  if (sig.length === 65) sig = sig.slice(0, 64);
  if (sig.length !== 64) throw new EmbeddedTxError("bad_signature");
  return sig;
}

/**
 * Puts the signature into the signer's slot and returns the transaction as base64. The signature must verify against the
 * message and the signer address, so a wrong or corrupted answer is rejected here and never reaches the server.
 */
export function attachEmbeddedSignature(plan: SigningPlan, signerAddress: string, signatureBase58: string): string {
  const sig = signatureBytesFromProvider(signatureBase58);
  if (!nacl.sign.detached.verify(plan.messageBytes, sig, bs58.decode(signerAddress))) throw new EmbeddedTxError("bad_signature");
  const out = plan.bytes.slice();
  out.set(sig, plan.signatureOffset);
  return bytesToBase64(out);
}
