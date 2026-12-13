/**
 * TEST FIXTURES ONLY. Recompiles a decoded message the way a wallet or web3.js does (keys grouped as writable signers,
 * read-only signers, writable non-signers, read-only non-signers), so a test can append an instruction and get the
 * re-indexed bytes a modifying wallet would produce. No real keys or funds.
 */
import bs58 from "bs58";
import { decodeMessage, type DecodedInstruction } from "@/lib/solana/message-compare";

const compact = (n: number) => Uint8Array.from(n < 0x80 ? [n] : [(n & 0x7f) | 0x80, n >> 7]);

export function messageOf(txBase64: string): Uint8Array {
  const bytes = Buffer.from(txBase64, "base64");
  const sigs = bytes[0];
  return bytes.subarray(1 + 64 * sigs);
}

export function compileMessage(m: { feePayer: string; blockhash: string; instructions: DecodedInstruction[] }): Uint8Array {
  const meta = new Map<string, { signer: boolean; writable: boolean }>([[m.feePayer, { signer: true, writable: true }]]);
  const note = (key: string, signer: boolean, writable: boolean) => {
    const cur = meta.get(key);
    meta.set(key, { signer: (cur?.signer ?? false) || signer, writable: (cur?.writable ?? false) || writable });
  };
  for (const ix of m.instructions) {
    note(ix.programId, false, false);
    for (const a of ix.accounts) note(a.key, a.signer, a.writable);
  }
  const keys = [...meta.keys()].filter((k) => k !== m.feePayer);
  const group = (signer: boolean, writable: boolean) => keys.filter((k) => meta.get(k)!.signer === signer && meta.get(k)!.writable === writable);
  const ws = [m.feePayer, ...group(true, true)];
  const rs = group(true, false);
  const wn = group(false, true);
  const rn = group(false, false);
  const ordered = [...ws, ...rs, ...wn, ...rn];
  const out: number[] = [ws.length + rs.length, rs.length, rn.length, ...compact(ordered.length)];
  for (const k of ordered) out.push(...bs58.decode(k));
  out.push(...bs58.decode(m.blockhash), ...compact(m.instructions.length));
  for (const ix of m.instructions) {
    const data = Buffer.from(ix.data, "hex");
    out.push(ordered.indexOf(ix.programId), ...compact(ix.accounts.length), ...ix.accounts.map((a) => ordered.indexOf(a.key)), ...compact(data.length), ...data);
  }
  return Uint8Array.from(out);
}

/** The ordered transaction with extra instructions appended (or placed first), signed in slot 0 with `sig`. */
export function modifiedTx(orderedTxBase64: string, extra: DecodedInstruction[], sig: Uint8Array, opts: { first?: boolean } = {}): string {
  const decoded = decodeMessage(messageOf(orderedTxBase64));
  if (!decoded) throw new Error("fixture: cannot decode");
  const instructions = opts.first ? [...extra, ...decoded.instructions] : [...decoded.instructions, ...extra];
  const message = compileMessage({ feePayer: decoded.feePayer, blockhash: decoded.recentBlockhash, instructions });
  return Buffer.from([...compact(1), ...sig, ...message]).toString("base64");
}

/**
 * A v0 message with address lookup tables, like a Jupiter swap. Account names are static addresses or `lut:<table>:<index>`.
 * Static keys are laid out as: fee payer (signer), `writable`, `readonly`. Loaded accounts follow in table order,
 * writable first, then read-only, so appending a static key shifts the flat index of every loaded account.
 */
export interface V0Spec {
  feePayer: string;
  writable: string[];
  readonly: string[];
  lookups: { table: string; writable: number[]; readonly: number[] }[];
  instructions: DecodedInstruction[];
  blockhash: string;
  /** A second required signer (read-only), placed right after the fee payer. */
  extraSigner?: string;
}

/** Table contents where entry i is the name `lut:<table>:<i>`, matching the account names the V0Spec fixtures use. */
export function identityTables(tables: string[], size = 16): Map<string, string[]> {
  return new Map(tables.map((t) => [t, Array.from({ length: size }, (_, i) => `lut:${t}:${i}`)]));
}

/** `tables` gives real table contents: loaded accounts are then named by the address the table holds at that index. */
export function compileV0(spec: V0Spec, tables?: ReadonlyMap<string, readonly string[]>): Uint8Array {
  const statics = [spec.feePayer, ...(spec.extraSigner ? [spec.extraSigner] : []), ...spec.writable, ...spec.readonly];
  const loaded = [
    ...spec.lookups.flatMap((l) => l.writable.map((i) => tables?.get(l.table)?.[i] ?? `lut:${l.table}:${i}`)),
    ...spec.lookups.flatMap((l) => l.readonly.map((i) => tables?.get(l.table)?.[i] ?? `lut:${l.table}:${i}`)),
  ];
  const flat = [...statics, ...loaded];
  const out: number[] = [0x80, spec.extraSigner ? 2 : 1, spec.extraSigner ? 1 : 0, spec.readonly.length, ...compact(statics.length)];
  for (const k of statics) out.push(...bs58.decode(k));
  out.push(...bs58.decode(spec.blockhash), ...compact(spec.instructions.length));
  for (const ix of spec.instructions) {
    const data = Buffer.from(ix.data, "hex");
    out.push(flat.indexOf(ix.programId), ...compact(ix.accounts.length), ...ix.accounts.map((a) => flat.indexOf(a.key)), ...compact(data.length), ...data);
  }
  out.push(...compact(spec.lookups.length));
  for (const l of spec.lookups) out.push(...bs58.decode(l.table), ...compact(l.writable.length), ...l.writable, ...compact(l.readonly.length), ...l.readonly);
  return Uint8Array.from(out);
}

export const txOf = (message: Uint8Array, sig: Uint8Array | null): string => Buffer.from([1, ...(sig ?? new Uint8Array(64)), ...message]).toString("base64");
