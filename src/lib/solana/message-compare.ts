import bs58 from "bs58";

/**
 * Structural comparison of an ordered message and the message a wallet signed. The default rule everywhere is exact
 * bytes. This module exists for one documented exception: Phantom may append Lighthouse assertion instructions to a
 * transaction before signing it (docs.phantom.com/developer-powertools/lighthouse). The exception is narrow and is
 * used for direct transfers (D-44) and Jupiter swaps (D-45), which use address lookup tables. Messages are compared by
 * effect after resolving lookup tables to real addresses (D-47), not by how accounts are packed. See DECISIONS.md and SECURITY.md.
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
   * decoder does not fetch tables. An account loaded from a table is identified here as `lut:<table>:<index>`;
   * `compareOrderedMessage` resolves these to real addresses using table contents the server fetched itself (D-47).
   */
  lookups: { table: string; writable: number[]; readonly: number[] }[];
  /** Serialized structure (static keys, header counts and instruction indexes), used to resolve loaded addresses against real table contents. */
  raw: { keys: string[]; readonlySigned: number; readonlyUnsigned: number; instructions: { program: number; accounts: number[]; data: string }[] };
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
  const rawInstructions: DecodedMessage["raw"]["instructions"] = [];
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
    const indexes: number[] = [];
    for (let a = 0; a < acctCount.value; a++) {
      const idx = message[o];
      if (idx === undefined || idx >= total) return null;
      indexes.push(idx);
      accounts.push({ key: keyOf(idx), signer: signer(idx), writable: writable(idx) });
      o += 1;
    }
    const dataLen = compactU16(message, o);
    if (!dataLen || dataLen.next + dataLen.value > message.length) return null;
    const data = Buffer.from(message.subarray(dataLen.next, dataLen.next + dataLen.value)).toString("hex");
    o = dataLen.next + dataLen.value;
    instructions.push({ programId: keys[program], accounts, data });
    rawInstructions.push({ program, accounts: indexes, data });
  }
  return {
    version,
    numRequiredSignatures,
    feePayer: keys[0],
    recentBlockhash,
    signers: keys.slice(0, numRequiredSignatures),
    instructions,
    lookups,
    raw: { keys, readonlySigned, readonlyUnsigned, instructions: rawInstructions },
  };
}

/** Contents of address lookup tables by table address, as fetched by the server. Never taken from the client. */
export type LookupTables = ReadonlyMap<string, readonly string[]>;

const short = (k: string) => `${k.slice(0, 4)}..`;

interface Flags {
  signer: boolean;
  writable: boolean;
}

interface ResolvedMessage {
  instructions: DecodedInstruction[];
  /** Every account of the message by real address (static keys and loaded table entries), with its message level flags. */
  accounts: Map<string, Flags>;
}

/** Replaces `lut:` ids by the real addresses held in the tables. A string is the reason the message cannot be resolved. */
function resolveMessage(d: DecodedMessage, tables: LookupTables): ResolvedMessage | string {
  const { keys, readonlySigned, readonlyUnsigned } = d.raw;
  const flat: { key: string; signer: boolean; writable: boolean }[] = keys.map((key, i) => ({
    key,
    signer: i < d.numRequiredSignatures,
    writable: i < d.numRequiredSignatures ? i < d.numRequiredSignatures - readonlySigned : i < keys.length - readonlyUnsigned,
  }));
  for (const writable of [true, false]) {
    for (const l of d.lookups) {
      const table = tables.get(l.table);
      if (!table) return `lookup table ${short(l.table)} unresolved`;
      for (const idx of writable ? l.writable : l.readonly) {
        const key = table[idx];
        if (key === undefined) return `lookup table ${short(l.table)} index ${idx} out of range`;
        flat.push({ key, signer: false, writable });
      }
    }
  }
  const accounts = new Map<string, Flags>();
  for (const a of flat) {
    // The runtime rejects a message that lists one address twice, so a duplicate is never a valid signed message.
    if (accounts.has(a.key)) return `account ${short(a.key)} listed twice`;
    accounts.set(a.key, { signer: a.signer, writable: a.writable });
  }
  const instructions = d.raw.instructions.map((ix) => ({
    programId: keys[ix.program],
    accounts: ix.accounts.map((i) => ({ key: flat[i].key, signer: flat[i].signer, writable: flat[i].writable })),
    data: ix.data,
  }));
  return { instructions, accounts };
}

const sameInstruction = (a: DecodedInstruction, b: DecodedInstruction) =>
  a.programId === b.programId &&
  a.data === b.data &&
  a.accounts.length === b.accounts.length &&
  a.accounts.every((x, i) => x.key === b.accounts[i].key && x.signer === b.accounts[i].signer && x.writable === b.accounts[i].writable);

/** Names the first difference between two instructions without printing amounts or full addresses. */
function describeDifference(a: DecodedInstruction, b: DecodedInstruction): string {
  if (a.programId !== b.programId) return "program changed";
  if (a.accounts.length !== b.accounts.length) return "account count changed";
  for (let n = 0; n < a.accounts.length; n++) {
    if (a.accounts[n].key !== b.accounts[n].key) return `account ${n} address changed`;
    if (a.accounts[n].signer !== b.accounts[n].signer || a.accounts[n].writable !== b.accounts[n].writable) return `account ${n} flag changed`;
  }
  return a.data !== b.data ? "data changed" : "same";
}

export type MessageComparison =
  | { kind: "same" }
  | { kind: "wallet_additions"; added: string[] }
  | { kind: "different"; summary: string; /** Short stable name of the rule that failed, for logs. */ rule: string };

/**
 * Compares the ordered message with the signed one by effect. Both are resolved to full account lists of real addresses
 * (static keys plus the entries of every referenced lookup table, read from `tables`), so a wallet that repacks the
 * lookup tables or moves an account between static keys and a table is judged on what the message does.
 * - `same`: identical bytes.
 * - `wallet_additions`: the message bytes differ and every ordered instruction is present, unchanged (program, data, ordered account addresses and
 *   flags) and in order, the fee payer, signers, blockhash and version are unchanged, no account of the signed message
 *   gained a signer or writable flag, and the only extra instructions call an allowlisted program with accounts that
 *   are read-only non-signers or already in the ordered message with the same flags.
 * - `different`: anything else, including a lookup table that is missing from `tables` or an index out of range. The
 *   summary names counts, program ids and the failed rule. It holds no transaction data, full keys or amounts.
 */
export function compareOrderedMessage(ordered: Uint8Array, signed: Uint8Array, tables: LookupTables = new Map()): MessageComparison {
  if (ordered.length === signed.length && Buffer.compare(ordered, signed) === 0) return { kind: "same" };
  const o = decodeMessage(ordered);
  const s = decodeMessage(signed);
  if (!o || !s) return { kind: "different", rule: "undecodable", summary: `undecodable ordered=${o ? "ok" : "no"} signed=${s ? "ok" : "no"}` };
  const diff = (reason: string, rule: string) => ({ kind: "different" as const, rule, summary: `${reason}; instructions ordered=${o.instructions.length} signed=${s.instructions.length}; signed programs=${s.instructions.map((i) => i.programId).join(",")}` });
  if (o.version !== s.version) return diff("version differs", "version");
  if (o.recentBlockhash !== s.recentBlockhash) return diff("blockhash differs", "blockhash");
  if (o.feePayer !== s.feePayer) return diff("fee payer differs", "fee_payer");
  if (o.numRequiredSignatures !== s.numRequiredSignatures || o.signers.join() !== s.signers.join()) return diff("signers differ", "signers");
  const ro = resolveMessage(o, tables);
  if (typeof ro === "string") return diff(`ordered: ${ro}`, "lookup_table_unresolved");
  const rs = resolveMessage(s, tables);
  if (typeof rs === "string") return diff(`signed: ${rs}`, "lookup_table_unresolved");

  // No account of the signed message may hold a privilege it did not hold in the ordered message, whether or not an instruction uses it.
  for (const [key, f] of rs.accounts) {
    const was = ro.accounts.get(key);
    if (f.signer && !was?.signer) return diff(`account ${short(key)} became a signer`, "account_flags");
    if (f.writable && !was?.writable) return diff(`account ${short(key)} became writable`, "account_flags");
  }

  // ComputeBudget limit and price are wallet managed: removed from both sides, validated on the signed side, then the rest is
  // compared as before (every other ordered instruction present, unchanged and in order).
  const orderedBudget = ro.instructions.filter((i) => parseBudget(i));
  const signedBudget = rs.instructions.filter((i) => parseBudget(i));
  const budgets = signedBudget.map((i) => parseBudget(i)!);
  const limits = budgets.filter((b): b is Extract<Budget, { kind: "limit" }> => b.kind === "limit");
  const prices = budgets.filter((b): b is Extract<Budget, { kind: "price" }> => b.kind === "price");
  if (limits.length > 1 || prices.length > 1) return diff("duplicate compute budget instruction", "compute_budget_duplicate");
  const oRest = ro.instructions.filter((i) => !parseBudget(i));
  const sRest = rs.instructions.filter((i) => !parseBudget(i));
  const effectiveUnits = limits[0]?.units ?? Math.min(MAX_COMPUTE_UNIT_LIMIT, DEFAULT_UNITS_PER_INSTRUCTION * Math.max(1, sRest.length));
  const budgetKey = (list: DecodedInstruction[]) => list.map((i) => i.data).sort().join();
  const budgetChanged = budgetKey(orderedBudget) !== budgetKey(signedBudget);
  // The caps bound what a wallet adds or rewrites. A budget identical to the ordered one came from the order itself (for
  // example a Jupiter priority fee) and is not the wallet's doing, so it is not refused for its size.
  if (budgetChanged) {
    if (effectiveUnits > MAX_COMPUTE_UNIT_LIMIT) return diff("compute unit limit above the cap", "compute_budget_cap");
    if (prices[0] && (BigInt(effectiveUnits) * prices[0].microLamports + 999_999n) / 1_000_000n > MAX_PRIORITY_FEE_LAMPORTS) return diff("priority fee above the cap", "compute_budget_cap");
  }

  const added: string[] = budgetChanged ? [COMPUTE_BUDGET_PROGRAM] : [];
  let next = 0;
  for (let i = 0; i < sRest.length; i++) {
    const ix = sRest[i];
    if (next < oRest.length && sameInstruction(ix, oRest[next])) {
      next++;
      continue;
    }
    if (!ALLOWED_WALLET_ADDITIONS.has(ix.programId)) {
      // The next ordered instruction was rewritten in place (same program) or an unknown program was inserted.
      const expected = oRest[next];
      if (expected && expected.programId === ix.programId) return diff(`instruction ${i} ${describeDifference(expected, ix)}`, "ordered_instruction");
      return diff(`added program ${short(ix.programId)} not allowed at instruction ${i}`, "program_not_allowed");
    }
    // A flag is per message, so an account the order already had keeps its ordered flags (an assertion on the payer wallet
    // sees it as a writable signer). Any account that is new to the message must be read-only and not a signer.
    for (let n = 0; n < ix.accounts.length; n++) {
      const a = ix.accounts[n];
      const known = ro.accounts.get(a.key);
      const ok = known ? known.signer === a.signer && known.writable === a.writable : !a.signer && !a.writable;
      if (!ok) return diff(`added instruction ${i} account ${n} changes a flag or adds a signer or writable account`, "account_flags");
    }
    added.push(ix.programId);
  }
  if (next !== oRest.length) {
    const near = sRest[next];
    return diff(`ordered instruction ${next} is missing or changed${near && near.programId === oRest[next].programId ? ` (${describeDifference(oRest[next], near)})` : ""}`, "ordered_instruction");
  }
  // No additions is a repack only (for example lookup tables rebuilt) with an identical effect. It is a modified message all the same.
  return { kind: "wallet_additions", added: [...new Set(added)] };
}

/**
 * Same comparison, loading lookup table contents through `loadTable` (the server's own RPC) once per table for this
 * call. A table that cannot be loaded or parsed (null or an error) is left out, which refuses the message as
 * `lookup_table_unresolved`. Table contents are never read from the client.
 */
export async function compareOrderedMessageWithTables(
  ordered: Uint8Array,
  signed: Uint8Array,
  loadTable: (address: string) => Promise<readonly string[] | null>,
): Promise<MessageComparison> {
  if (ordered.length === signed.length && Buffer.compare(ordered, signed) === 0) return { kind: "same" };
  const addresses = new Set<string>();
  for (const m of [decodeMessage(ordered), decodeMessage(signed)]) for (const l of m?.lookups ?? []) addresses.add(l.table);
  const tables = new Map<string, readonly string[]>();
  await Promise.all(
    [...addresses].map(async (a) => {
      try {
        const t = await loadTable(a);
        if (t) tables.set(a, t);
      } catch {
        // Unavailable RPC leaves the table unresolved, which refuses the message. Nothing is sent.
      }
    }),
  );
  return compareOrderedMessage(ordered, signed, tables);
}
