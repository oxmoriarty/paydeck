import bs58 from "bs58";
import { ASSOCIATED_TOKEN_PROGRAM, deriveAta } from "./ata";

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
/** SPL Memo program (v2). A memo instruction carries UTF-8 text and needs no accounts. */
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/** Solana Pay extras for a transfer: reference keys go on the transfer instruction, the memo is a Memo program instruction. */
export interface TransferExtras {
  /** Read-only, non-signer account keys added to the transfer instruction. Duplicates are dropped. */
  references?: string[];
  memo?: string;
}

const uniqueReferences = (refs: string[] | undefined, taken: string[]): string[] => {
  const out: string[] = [];
  for (const r of refs ?? []) {
    // A reference must be a fresh key. One that equals an account already in the message would change that account's flags.
    if (taken.includes(r)) throw new Error("invalid_reference");
    if (!out.includes(r)) out.push(r);
  }
  return out;
};

/** The Memo instruction, first in the transaction (account index of the Memo program is passed in). */
const memoInstruction = (programIdx: number, memo: string): number[] => {
  const data = Buffer.from(memo, "utf8");
  return [programIdx, ...compact(0), ...compact(data.length), ...data];
};

export interface UsdcTransferParams {
  /** Merchant wallet. Fee payer, token authority and the only signer. */
  sender: string;
  /** Wallet that receives the USDC (the verified payer wallet). */
  recipient: string;
  usdcMint: string;
  usdcTokenProgram: string;
  amountBaseUnits: bigint;
  decimals: number;
  recentBlockhash: string;
  /** Add an idempotent create-ATA instruction (funded by the sender) because the recipient token account is missing. */
  createRecipientAta: boolean;
  /** Solana Pay references and memo. */
  extras?: TransferExtras;
}

const compact = (n: number): number[] => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, n >> 7]);

/**
 * Builds an unsigned legacy transaction: optional `CreateIdempotent` ATA instruction followed by
 * `TransferChecked`. The destination is always the recipient's associated token account, derived
 * here, never taken from a client. Returns base64 with an empty (zero) signature slot for the sender.
 */
export async function buildUsdcTransfer(p: UsdcTransferParams): Promise<{ transactionBase64: string; sourceAta: string; destinationAta: string }> {
  if (p.sender === p.recipient) throw new Error("same_wallet");
  if (p.amountBaseUnits <= 0n || p.amountBaseUnits > 0xffff_ffff_ffff_ffffn) throw new Error("invalid_amount");
  const sourceAta = await deriveAta(p.sender, p.usdcTokenProgram, p.usdcMint);
  const destinationAta = await deriveAta(p.recipient, p.usdcTokenProgram, p.usdcMint);

  // Account order: writable signer, writable non-signers, readonly non-signers.
  const keys: string[] = [p.sender, sourceAta, destinationAta];
  const readonly: string[] = [];
  if (p.createRecipientAta) readonly.push(p.recipient);
  readonly.push(p.usdcMint, p.usdcTokenProgram);
  if (p.createRecipientAta) readonly.push(SYSTEM_PROGRAM, ASSOCIATED_TOKEN_PROGRAM);
  const references = uniqueReferences(p.extras?.references, [...keys, ...readonly, p.recipient, MEMO_PROGRAM]);
  readonly.push(...references);
  if (p.extras?.memo) readonly.push(MEMO_PROGRAM);
  keys.push(...readonly);
  const idx = (k: string) => keys.indexOf(k);

  const instructions: number[][] = [];
  if (p.extras?.memo) instructions.push(memoInstruction(idx(MEMO_PROGRAM), p.extras.memo));
  if (p.createRecipientAta) {
    instructions.push([
      idx(ASSOCIATED_TOKEN_PROGRAM),
      ...compact(6),
      idx(p.sender),
      idx(destinationAta),
      idx(p.recipient),
      idx(p.usdcMint),
      idx(SYSTEM_PROGRAM),
      idx(p.usdcTokenProgram),
      ...compact(1),
      1, // AssociatedTokenAccountInstruction::CreateIdempotent
    ]);
  }
  const data = Buffer.alloc(10);
  data.writeUInt8(12, 0); // TokenInstruction::TransferChecked
  data.writeBigUInt64LE(p.amountBaseUnits, 1);
  data.writeUInt8(p.decimals, 9);
  instructions.push([
    idx(p.usdcTokenProgram),
    ...compact(4 + references.length),
    idx(sourceAta),
    idx(p.usdcMint),
    idx(destinationAta),
    idx(p.sender),
    ...references.map(idx),
    ...compact(data.length),
    ...data,
  ]);

  const message: number[] = [1, 0, readonly.length, ...compact(keys.length)];
  for (const k of keys) message.push(...bs58.decode(k));
  message.push(...bs58.decode(p.recentBlockhash), ...compact(instructions.length));
  for (const ix of instructions) message.push(...ix);

  const tx = Buffer.from([...compact(1), ...new Uint8Array(64), ...message]);
  return { transactionBase64: tx.toString("base64"), sourceAta, destinationAta };
}

export interface SolTransferParams {
  /** Payer wallet. Fee payer, source and the only signer. */
  sender: string;
  recipient: string;
  lamports: bigint;
  recentBlockhash: string;
  extras?: TransferExtras;
}

/**
 * Builds an unsigned legacy transaction with one System Program `Transfer` from the sender to the recipient wallet.
 * The destination is the recipient wallet itself (server resolved, never taken from a client).
 */
export function buildSolTransfer(p: SolTransferParams): { transactionBase64: string } {
  if (p.sender === p.recipient) throw new Error("same_wallet");
  if (p.lamports <= 0n || p.lamports > 0xffff_ffff_ffff_ffffn) throw new Error("invalid_amount");
  const references = uniqueReferences(p.extras?.references, [p.sender, p.recipient, SYSTEM_PROGRAM, MEMO_PROGRAM]);
  // Writable signer, writable recipient, then read-only non-signers: references, the System Program and the Memo program.
  const keys = [p.sender, p.recipient, ...references, SYSTEM_PROGRAM, ...(p.extras?.memo ? [MEMO_PROGRAM] : [])];
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2, 0); // SystemInstruction::Transfer
  data.writeBigUInt64LE(p.lamports, 4);
  const instruction = [keys.indexOf(SYSTEM_PROGRAM), ...compact(2 + references.length), 0, 1, ...references.map((r) => keys.indexOf(r)), ...compact(data.length), ...data];
  const instructions = [...(p.extras?.memo ? [memoInstruction(keys.indexOf(MEMO_PROGRAM), p.extras.memo)] : []), instruction];
  const message: number[] = [1, 0, keys.length - 2, ...compact(keys.length)];
  for (const k of keys) message.push(...bs58.decode(k));
  message.push(...bs58.decode(p.recentBlockhash), ...compact(instructions.length));
  for (const ix of instructions) message.push(...ix);
  const tx = Buffer.from([...compact(1), ...new Uint8Array(64), ...message]);
  return { transactionBase64: tx.toString("base64") };
}
