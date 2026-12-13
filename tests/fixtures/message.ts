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
