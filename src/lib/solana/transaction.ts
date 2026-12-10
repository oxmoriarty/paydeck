import bs58 from "bs58";

export class TxParseError extends Error {
  constructor(public code: "malformed" | "unsupported_version") {
    super(code);
  }
}

export interface ParsedTransaction {
  version: "legacy" | 0;
  signatures: Uint8Array[];
  /** Serialized message bytes. This is what wallets sign and what order binding compares. */
  messageBytes: Uint8Array;
  numRequiredSignatures: number;
  /** Static account keys only. Address lookup table accounts are not resolved. */
  accountKeys: string[];
  recentBlockhash: string;
}

function readCompactU16(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const b = bytes[offset + i];
    if (b === undefined) throw new TxParseError("malformed");
    value |= (b & 0x7f) << (7 * i);
    if ((b & 0x80) === 0) return { value, next: offset + i + 1 };
  }
  throw new TxParseError("malformed");
}

/** Parses the parts of a serialized legacy or v0 transaction that Paydeck checks. Version 1 is rejected. */
export function parseTransaction(base64: string): ParsedTransaction {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0 || bytes.length > 4096) throw new TxParseError("malformed");
  const sigCount = readCompactU16(bytes, 0);
  let offset = sigCount.next;
  const signatures: Uint8Array[] = [];
  for (let i = 0; i < sigCount.value; i++) {
    if (offset + 64 > bytes.length) throw new TxParseError("malformed");
    signatures.push(bytes.subarray(offset, offset + 64));
    offset += 64;
  }
  const messageStart = offset;
  let version: "legacy" | 0 = "legacy";
  const first = bytes[offset];
  if (first === undefined) throw new TxParseError("malformed");
  if (first & 0x80) {
    if ((first & 0x7f) !== 0) throw new TxParseError("unsupported_version");
    version = 0;
    offset += 1;
  }
  if (offset + 3 > bytes.length) throw new TxParseError("malformed");
  const numRequiredSignatures = bytes[offset];
  offset += 3;
  const keyCount = readCompactU16(bytes, offset);
  offset = keyCount.next;
  const accountKeys: string[] = [];
  for (let i = 0; i < keyCount.value; i++) {
    if (offset + 32 > bytes.length) throw new TxParseError("malformed");
    accountKeys.push(bs58.encode(bytes.subarray(offset, offset + 32)));
    offset += 32;
  }
  if (offset + 32 > bytes.length) throw new TxParseError("malformed");
  const recentBlockhash = bs58.encode(bytes.subarray(offset, offset + 32));
  if (numRequiredSignatures === 0 || numRequiredSignatures > accountKeys.length || sigCount.value !== numRequiredSignatures) {
    throw new TxParseError("malformed");
  }
  return {
    version,
    signatures,
    messageBytes: bytes.subarray(messageStart),
    numRequiredSignatures,
    accountKeys,
    recentBlockhash,
  };
}

export function isPresentSignature(sig: Uint8Array | undefined): boolean {
  return !!sig && sig.length === 64 && sig.some((b) => b !== 0);
}

/** True when `wallet` is a required signer of the transaction and its signature slot is filled. */
export function signedBy(tx: ParsedTransaction, wallet: string): boolean {
  const idx = tx.accountKeys.indexOf(wallet);
  return idx >= 0 && idx < tx.numRequiredSignatures && isPresentSignature(tx.signatures[idx]);
}

/** Transaction id when the fee payer signature is present (the payer is the taker). Otherwise null. */
export function knownSignature(tx: ParsedTransaction): string | null {
  return isPresentSignature(tx.signatures[0]) ? bs58.encode(tx.signatures[0]) : null;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}
