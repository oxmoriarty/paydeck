import bs58 from "bs58";

/**
 * Structural comparison of an ordered message and the message a wallet signed. The default rule everywhere is exact
 * bytes. This module exists for one documented exception: Phantom may append Lighthouse assertion instructions to a
 * transaction before signing it (docs.phantom.com/developer-powertools/lighthouse). The exception is narrow and is
 * only used for direct transfers. See DECISIONS.md D-44 and SECURITY.md.
 */

/** Lighthouse program (mainnet beta and devnet). Assertion instructions read accounts and fail the transaction on a mismatch. */
export const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

/** Programs a wallet is documented to add. Only these may appear as additions, and only read-only. */
export const ALLOWED_WALLET_ADDITIONS: ReadonlySet<string> = new Set([LIGHTHOUSE_PROGRAM]);

export interface DecodedAccount {
  key: string;
  signer: boolean;
  writable: boolean;
}

export interface DecodedInstruction {
  programId: string;
  accounts: DecodedAccount[];
  data: string;
}

export interface DecodedMessage {
  version: "legacy" | 0;
  numRequiredSignatures: number;
  feePayer: string;
  recentBlockhash: string;
  /** Signer keys, in message order. */
  signers: string[];
  instructions: DecodedInstruction[];
  /** Address lookup tables are not resolved, so a message that uses them is never accepted as modified. */
  usesLookupTables: boolean;
}

function compactU16(bytes: Uint8Array, offset: number): { value: number; next: number } | null {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const b = bytes[offset + i];
    if (b === undefined) return null;
    value |= (b & 0x7f) << (7 * i);
    if ((b & 0x80) === 0) return { value, next: offset + i + 1 };
  }
  return null;
}

/** Decodes a serialized legacy or v0 message. Returns null for anything it cannot read completely. */
export function decodeMessage(message: Uint8Array): DecodedMessage | null {
  let o = 0;
  let version: "legacy" | 0 = "legacy";
  const first = message[0];
  if (first === undefined) return null;
  if (first & 0x80) {
    if ((first & 0x7f) !== 0) return null;
    version = 0;
    o = 1;
  }
  const numRequiredSignatures = message[o];
  const readonlySigned = message[o + 1];
  const readonlyUnsigned = message[o + 2];
  if (numRequiredSignatures === undefined || readonlySigned === undefined || readonlyUnsigned === undefined) return null;
  o += 3;
  const keyCount = compactU16(message, o);
  if (!keyCount) return null;
  o = keyCount.next;
  const keys: string[] = [];
  for (let i = 0; i < keyCount.value; i++) {
    if (o + 32 > message.length) return null;
    keys.push(bs58.encode(message.subarray(o, o + 32)));
    o += 32;
  }
  if (numRequiredSignatures === 0 || numRequiredSignatures > keys.length || readonlySigned > numRequiredSignatures || readonlyUnsigned > keys.length - numRequiredSignatures) return null;
  if (o + 32 > message.length) return null;
  const recentBlockhash = bs58.encode(message.subarray(o, o + 32));
  o += 32;
  const ixCount = compactU16(message, o);
  if (!ixCount) return null;
  o = ixCount.next;
  const signer = (i: number) => i < numRequiredSignatures;
  const writable = (i: number) => (i < numRequiredSignatures ? i < numRequiredSignatures - readonlySigned : i < keys.length - readonlyUnsigned);
  const instructions: DecodedInstruction[] = [];
  for (let n = 0; n < ixCount.value; n++) {
    const program = message[o];
    if (program === undefined || program >= keys.length) return null;
    o += 1;
    const acctCount = compactU16(message, o);
    if (!acctCount) return null;
    o = acctCount.next;
    const accounts: DecodedAccount[] = [];
    for (let a = 0; a < acctCount.value; a++) {
      const idx = message[o];
      if (idx === undefined || idx >= keys.length) return null;
      accounts.push({ key: keys[idx], signer: signer(idx), writable: writable(idx) });
      o += 1;
    }
    const dataLen = compactU16(message, o);
    if (!dataLen || dataLen.next + dataLen.value > message.length) return null;
    const data = Buffer.from(message.subarray(dataLen.next, dataLen.next + dataLen.value)).toString("hex");
    o = dataLen.next + dataLen.value;
    instructions.push({ programId: keys[program], accounts, data });
  }
  let usesLookupTables = false;
  if (version === 0) {
    const lookups = compactU16(message, o);
    if (!lookups) return null;
    usesLookupTables = lookups.value > 0;
    if (usesLookupTables) o = message.length;
    else o = lookups.next;
  }
  if (o !== message.length) return null;
  return { version, numRequiredSignatures, feePayer: keys[0], recentBlockhash, signers: keys.slice(0, numRequiredSignatures), instructions, usesLookupTables };
}

const sameInstruction = (a: DecodedInstruction, b: DecodedInstruction) =>
  a.programId === b.programId &&
  a.data === b.data &&
  a.accounts.length === b.accounts.length &&
  a.accounts.every((x, i) => x.key === b.accounts[i].key && x.signer === b.accounts[i].signer && x.writable === b.accounts[i].writable);

export type MessageComparison =
  | { kind: "same" }
  | { kind: "wallet_additions"; added: string[] }
  | { kind: "different"; summary: string };

/**
 * Compares the ordered message with the signed one.
 * - `same`: identical bytes.
 * - `wallet_additions`: every ordered instruction is present, unchanged and in order, the fee payer, signers, blockhash
 *   and version are unchanged, and the only extra instructions call an allowlisted program with read-only, non-signer accounts.
 * - `different`: anything else. The summary names counts, program ids and the first differing field. It holds no
 *   transaction data, keys of accounts or amounts.
 */
export function compareOrderedMessage(ordered: Uint8Array, signed: Uint8Array): MessageComparison {
  if (ordered.length === signed.length && Buffer.compare(ordered, signed) === 0) return { kind: "same" };
  const o = decodeMessage(ordered);
  const s = decodeMessage(signed);
  if (!o || !s) return { kind: "different", summary: `undecodable ordered=${o ? "ok" : "no"} signed=${s ? "ok" : "no"}` };
  const diff = (reason: string) => ({ kind: "different" as const, summary: `${reason}; instructions ordered=${o.instructions.length} signed=${s.instructions.length}; signed programs=${s.instructions.map((i) => i.programId).join(",")}` });
  if (o.version !== s.version) return diff("version differs");
  if (o.usesLookupTables || s.usesLookupTables) return diff("lookup tables in use");
  if (o.recentBlockhash !== s.recentBlockhash) return diff("blockhash differs");
  if (o.feePayer !== s.feePayer) return diff("fee payer differs");
  if (o.numRequiredSignatures !== s.numRequiredSignatures || o.signers.join() !== s.signers.join()) return diff("signers differ");

  const flags = new Map<string, { signer: boolean; writable: boolean }>([[o.feePayer, { signer: true, writable: true }]]);
  for (const ix of o.instructions) for (const a of ix.accounts) flags.set(a.key, { signer: a.signer, writable: a.writable });
  const added: string[] = [];
  let next = 0;
  for (let i = 0; i < s.instructions.length; i++) {
    const ix = s.instructions[i];
    if (next < o.instructions.length && sameInstruction(ix, o.instructions[next])) {
      next++;
      continue;
    }
    if (!ALLOWED_WALLET_ADDITIONS.has(ix.programId)) return diff(`instruction ${i} is not an ordered instruction and program ${ix.programId} is not allowed`);
    // A flag is per message, so an account the order already had keeps its ordered flags (an assertion on the payer wallet
    // sees it as a writable signer). Any account that is new to the message must be read-only and not a signer.
    const bad = ix.accounts.some((a) => {
      const known = flags.get(a.key);
      return known ? known.signer !== a.signer || known.writable !== a.writable : a.signer || a.writable;
    });
    if (bad) return diff(`added instruction ${i} (${ix.programId}) changes an account flag or adds a signer or writable account`);
    added.push(ix.programId);
  }
  if (next !== o.instructions.length) return diff(`ordered instruction ${next} is missing or changed`);
  if (added.length === 0) return diff("messages differ with no added instruction");
  return { kind: "wallet_additions", added };
}
