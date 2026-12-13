import bs58 from "bs58";

/**
 * Structural comparison of an ordered message and the message a wallet signed. The default rule everywhere is exact
 * bytes. This module exists for one documented exception: Phantom may append Lighthouse assertion instructions to a
 * transaction before signing it (docs.phantom.com/developer-powertools/lighthouse). The exception is narrow and is
 * used for direct transfers (D-44) and Jupiter swaps (D-45), which use address lookup tables. See DECISIONS.md and SECURITY.md.
 */

/** Lighthouse program (mainnet beta and devnet). Assertion instructions read accounts and fail the transaction on a mismatch. */
export const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

/** Programs a wallet is documented to add. Only these may appear as additions, and only read-only. */
export const ALLOWED_WALLET_ADDITIONS: ReadonlySet<string> = new Set([LIGHTHOUSE_PROGRAM]);

/**
 * ComputeBudget program. Phantom documents adding a compute unit limit and price to dapp transactions that have none
 * (docs.phantom.com/developer-powertools/solana-priority-fees), and a wallet may change the ones a swap already carries.
 * These two instructions take no accounts and cannot move funds, so they are accepted within caps (D-46). Heap frame,
 * loaded accounts data size and anything malformed are never accepted as a change.
 */
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/** Protocol maximum compute units per transaction. */
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;
/** Cap on the priority fee a wallet may set: limit times price, in lamports (0.005 SOL). Priority fee is paid by the fee payer in SOL, never in the payment token. */
export const MAX_PRIORITY_FEE_LAMPORTS = 5_000_000n;
/** Default per instruction compute units when a transaction has no limit instruction. */
const DEFAULT_UNITS_PER_INSTRUCTION = 200_000;

type Budget = { kind: "limit"; units: number } | { kind: "price"; microLamports: bigint };

/** Reads SetComputeUnitLimit (2, u32) and SetComputeUnitPrice (3, u64). Null for every other shape. */
function parseBudget(ix: DecodedInstruction): Budget | null {
  if (ix.programId !== COMPUTE_BUDGET_PROGRAM || ix.accounts.length !== 0) return null;
  const data = Buffer.from(ix.data, "hex");
  if (data[0] === 2 && data.length === 5) return { kind: "limit", units: data.readUInt32LE(1) };
  if (data[0] === 3 && data.length === 9) return { kind: "price", microLamports: data.readBigUInt64LE(1) };
  return null;
}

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
  /**
   * Address lookup table entries exactly as serialized (table address, writable and readonly indexes, in order). The
   * tables themselves are never fetched. An account loaded from a table is identified as `lut:<table>:<index>`, which
   * stays stable when static keys are appended and shifts the flat account index of every loaded address.
   */
  lookups: { table: string; writable: number[]; readonly: number[] }[];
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
  // Instructions are read first (they reference the flat account list), then the lookup table section.
  const ixStart = o;
  const skipInstructions = (): boolean => {
    const c = compactU16(message, ixStart);
    if (!c) return false;
    let p = c.next;
    for (let n = 0; n < c.value; n++) {
      if (message[p] === undefined) return false;
      p += 1;
      const ac = compactU16(message, p);
      if (!ac) return false;
      p = ac.next + ac.value;
      const dl = compactU16(message, p);
      if (!dl) return false;
      p = dl.next + dl.value;
    }
    if (p > message.length) return false;
    o = p;
    return true;
  };
  if (!skipInstructions()) return null;
  const lookups: DecodedMessage["lookups"] = [];
  if (version === 0) {
    const count = compactU16(message, o);
    if (!count) return null;
    o = count.next;
    for (let t = 0; t < count.value; t++) {
      if (o + 32 > message.length) return null;
      const table = bs58.encode(message.subarray(o, o + 32));
      o += 32;
      const w = compactU16(message, o);
      if (!w || w.next + w.value > message.length) return null;
      const writableIdx = Array.from(message.subarray(w.next, w.next + w.value));
      o = w.next + w.value;
      const r = compactU16(message, o);
      if (!r || r.next + r.value > message.length) return null;
      const readonlyIdx = Array.from(message.subarray(r.next, r.next + r.value));
      o = r.next + r.value;
      lookups.push({ table, writable: writableIdx, readonly: readonlyIdx });
    }
  }
  if (o !== message.length) return null;

  // Flat account list: static keys, then loaded writable (all tables in order), then loaded readonly.
  const loaded: { id: string; writable: boolean }[] = [
    ...lookups.flatMap((l) => l.writable.map((i) => ({ id: `lut:${l.table}:${i}`, writable: true }))),
    ...lookups.flatMap((l) => l.readonly.map((i) => ({ id: `lut:${l.table}:${i}`, writable: false }))),
  ];
  const total = keys.length + loaded.length;
  const signer = (i: number) => i < numRequiredSignatures;
  const writable = (i: number) =>
    i >= keys.length ? loaded[i - keys.length].writable : i < numRequiredSignatures ? i < numRequiredSignatures - readonlySigned : i < keys.length - readonlyUnsigned;
  const keyOf = (i: number) => (i < keys.length ? keys[i] : loaded[i - keys.length].id);
  const instructions: DecodedInstruction[] = [];
  o = ixStart;
  const ixCount = compactU16(message, o);
  if (!ixCount) return null;
  o = ixCount.next;
  for (let n = 0; n < ixCount.value; n++) {
    const program = message[o];
    // A program id is always a static key.
    if (program === undefined || program >= keys.length) return null;
    o += 1;
    const acctCount = compactU16(message, o);
    if (!acctCount) return null;
    o = acctCount.next;
    const accounts: DecodedAccount[] = [];
    for (let a = 0; a < acctCount.value; a++) {
      const idx = message[o];
      if (idx === undefined || idx >= total) return null;
      accounts.push({ key: keyOf(idx), signer: signer(idx), writable: writable(idx) });
      o += 1;
    }
    const dataLen = compactU16(message, o);
    if (!dataLen || dataLen.next + dataLen.value > message.length) return null;
    const data = Buffer.from(message.subarray(dataLen.next, dataLen.next + dataLen.value)).toString("hex");
    o = dataLen.next + dataLen.value;
    instructions.push({ programId: keys[program], accounts, data });
  }
  return { version, numRequiredSignatures, feePayer: keys[0], recentBlockhash, signers: keys.slice(0, numRequiredSignatures), instructions, lookups };
}

const sameInstruction = (a: DecodedInstruction, b: DecodedInstruction) =>
  a.programId === b.programId &&
  a.data === b.data &&
  a.accounts.length === b.accounts.length &&
  a.accounts.every((x, i) => x.key === b.accounts[i].key && x.signer === b.accounts[i].signer && x.writable === b.accounts[i].writable);

export type MessageComparison =
  | { kind: "same" }
  | { kind: "wallet_additions"; added: string[] }
  | { kind: "different"; summary: string; /** Short stable name of the rule that failed, for logs. */ rule: string };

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
  if (!o || !s) return { kind: "different", rule: "undecodable", summary: `undecodable ordered=${o ? "ok" : "no"} signed=${s ? "ok" : "no"}` };
  const diff = (reason: string, rule: string) => ({ kind: "different" as const, rule, summary: `${reason}; instructions ordered=${o.instructions.length} signed=${s.instructions.length}; signed programs=${s.instructions.map((i) => i.programId).join(",")}` });
  if (o.version !== s.version) return diff("version differs", "version");
  // Lookup table entries must be identical (same tables, same indexes, same order), so every loaded address is unchanged.
  if (JSON.stringify(o.lookups) !== JSON.stringify(s.lookups)) return diff("lookup tables differ", "lookup_tables");
  if (o.recentBlockhash !== s.recentBlockhash) return diff("blockhash differs", "blockhash");
  if (o.feePayer !== s.feePayer) return diff("fee payer differs", "fee_payer");
  if (o.numRequiredSignatures !== s.numRequiredSignatures || o.signers.join() !== s.signers.join()) return diff("signers differ", "signers");

  // ComputeBudget limit and price are wallet managed: removed from both sides, validated on the signed side, then the rest is
  // compared as before (every other ordered instruction present, unchanged and in order).
  const orderedBudget = o.instructions.filter((i) => parseBudget(i));
  const signedBudget = s.instructions.filter((i) => parseBudget(i));
  const budgets = signedBudget.map((i) => parseBudget(i)!);
  const limits = budgets.filter((b): b is Extract<Budget, { kind: "limit" }> => b.kind === "limit");
  const prices = budgets.filter((b): b is Extract<Budget, { kind: "price" }> => b.kind === "price");
  if (limits.length > 1 || prices.length > 1) return diff("duplicate compute budget instruction", "compute_budget_duplicate");
  const oRest = o.instructions.filter((i) => !parseBudget(i));
  const sRest = s.instructions.filter((i) => !parseBudget(i));
  const effectiveUnits = limits[0]?.units ?? Math.min(MAX_COMPUTE_UNIT_LIMIT, DEFAULT_UNITS_PER_INSTRUCTION * Math.max(1, sRest.length));
  const budgetKey = (list: DecodedInstruction[]) => list.map((i) => i.data).sort().join();
  const budgetChanged = budgetKey(orderedBudget) !== budgetKey(signedBudget);
  // The caps bound what a wallet adds or rewrites. A budget identical to the ordered one came from the order itself (for
  // example a Jupiter priority fee) and is not the wallet's doing, so it is not refused for its size.
  if (budgetChanged) {
    if (effectiveUnits > MAX_COMPUTE_UNIT_LIMIT) return diff("compute unit limit above the cap", "compute_budget_cap");
    if (prices[0] && (BigInt(effectiveUnits) * prices[0].microLamports + 999_999n) / 1_000_000n > MAX_PRIORITY_FEE_LAMPORTS) return diff("priority fee above the cap", "compute_budget_cap");
  }

  const flags = new Map<string, { signer: boolean; writable: boolean }>([[o.feePayer, { signer: true, writable: true }]]);
  for (const ix of o.instructions) for (const a of ix.accounts) flags.set(a.key, { signer: a.signer, writable: a.writable });
  const added: string[] = budgetChanged ? [COMPUTE_BUDGET_PROGRAM] : [];
  let next = 0;
  for (let i = 0; i < sRest.length; i++) {
    const ix = sRest[i];
    if (next < oRest.length && sameInstruction(ix, oRest[next])) {
      next++;
      continue;
    }
    if (!ALLOWED_WALLET_ADDITIONS.has(ix.programId)) return diff(`instruction ${i} is not an ordered instruction and program ${ix.programId} is not allowed`, "program_not_allowed");
    // A flag is per message, so an account the order already had keeps its ordered flags (an assertion on the payer wallet
    // sees it as a writable signer). Any account that is new to the message must be read-only and not a signer.
    // An account loaded from a lookup table that the order did not already use cannot be added at all.
    const bad = ix.accounts.some((a) => {
      const known = flags.get(a.key);
      if (known) return known.signer !== a.signer || known.writable !== a.writable;
      return a.key.startsWith("lut:") || a.signer || a.writable;
    });
    if (bad) return diff(`added instruction ${i} (${ix.programId}) changes an account flag or adds a signer or writable account`, "account_flags");
    added.push(ix.programId);
  }
  if (next !== oRest.length) return diff(`ordered instruction ${next} is missing or changed`, "ordered_instruction");
  if (added.length === 0) return diff("messages differ with no added instruction", "no_addition");
  return { kind: "wallet_additions", added };
}
