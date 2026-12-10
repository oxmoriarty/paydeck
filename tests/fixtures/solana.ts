/**
 * TEST FIXTURES ONLY. Transactions and RPC results here are hand built to match the documented
 * formats (Solana transaction wire format; RPC jsonParsed getTransaction). They are NOT real
 * Mainnet data and no real funds or keys are involved.
 */
import bs58 from "bs58";
import { deriveAta } from "@/lib/solana/ata";
import type { ParsedInstruction, ParsedTx } from "@/lib/solana/rpc";
import { SYSTEM_PROGRAM } from "@/lib/solana/tx-evidence";

const WSOL_MINT = "So11111111111111111111111111111111111111112";

export const addr = (n: number) => bs58.encode(new Uint8Array(32).fill(n));
export const sigOf = (n: number) => bs58.encode(new Uint8Array(64).fill(n));

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const PAYER = addr(11);
export const RECIPIENT = addr(12);
export const OTHER = addr(13);
export const GAS_PAYER = addr(14);
export const BONK = addr(15);
export const BLOCKHASH = addr(21);
export const TEMP_WSOL = addr(31);
export const UNRELATED = addr(32);

/** Parsed system program transfer, as returned by getTransaction with jsonParsed encoding. */
export const sysTransfer = (source: string, destination: string, lamports: number): ParsedInstruction => ({
  program: "system",
  programId: SYSTEM_PROGRAM,
  parsed: { type: "transfer", info: { source, destination, lamports } },
});
export const sysCreateAccount = (source: string, newAccount: string, lamports: number): ParsedInstruction => ({
  program: "system",
  programId: SYSTEM_PROGRAM,
  parsed: { type: "createAccount", info: { source, newAccount, lamports, space: 165, owner: TOKEN_PROGRAM } },
});
export const initTokenAccount = (account: string, mint: string, owner: string): ParsedInstruction => ({
  program: "spl-token",
  programId: TOKEN_PROGRAM,
  parsed: { type: "initializeAccount3", info: { account, mint, owner } },
});

const compact = (n: number) => Uint8Array.from(n < 0x80 ? [n] : [(n & 0x7f) | 0x80, n >> 7]);

export function buildTx(opts: {
  keys: string[];
  numSigs?: number;
  /** One entry per required signature. null leaves the slot empty (zero filled). */
  sigs?: (Uint8Array | null)[];
  blockhash?: string;
  version?: "legacy" | 0 | 1;
  /** Extra byte appended to the message so two otherwise identical messages differ. */
  salt?: number;
}): string {
  const numSigs = opts.numSigs ?? 1;
  const parts: number[] = [...compact(numSigs)];
  for (let i = 0; i < numSigs; i++) parts.push(...(opts.sigs?.[i] ?? new Uint8Array(64)));
  const v = opts.version ?? 0;
  if (v === 0) parts.push(0x80);
  if (v === 1) parts.push(0x81);
  parts.push(numSigs, 0, 0);
  parts.push(...compact(opts.keys.length));
  for (const k of opts.keys) parts.push(...bs58.decode(k));
  parts.push(...bs58.decode(opts.blockhash ?? BLOCKHASH));
  parts.push(...compact(0));
  if (v === 0) parts.push(...compact(0));
  if (opts.salt !== undefined) parts.push(opts.salt);
  return Buffer.from(parts).toString("base64");
}

export interface TxFixtureOpts {
  signature: string;
  payer?: string;
  recipient?: string;
  blockhash?: string;
  err?: unknown;
  usdcBefore?: string | null;
  usdcAfter?: string;
  /** Override the destination token account (wrong account fixture). */
  destinationKey?: string;
  destinationOwner?: string;
  destinationMint?: string;
  payerSigner?: boolean;
  inputMint?: string;
  inputBefore?: string;
  inputAfter?: string;
  payerLamportsBefore?: number;
  /** Defaults to the balance implied by a correct swap: before minus swap input minus fee. */
  payerLamportsAfter?: number;
  /** SOL spent by the swap itself. Defaults to 100_000_000 for SOL input and 0 for SPL input. */
  swapLamports?: number;
  /** Network plus priority fee. Defaults to 5000. */
  fee?: number;
  /** Replaces the default instruction list entirely. */
  instructions?: ParsedInstruction[];
  /** Appended to the default instruction list. */
  extraInstructions?: ParsedInstruction[];
  innerInstructions?: ParsedInstruction[];
  /** Simulates an RPC that did not return these fields. */
  omit?: ("fee" | "instructions" | "innerInstructions")[];
  /** Extra lamports debited from the payer (and explained by instructions the test supplies). */
  extraPayerDebit?: number;
}

/** Finalized parsed transaction for a swap into the recipient's USDC ATA. */
export async function finalizedTx(o: TxFixtureOpts): Promise<ParsedTx> {
  const payer = o.payer ?? PAYER;
  const recipient = o.recipient ?? RECIPIENT;
  const ata = o.destinationKey ?? (await deriveAta(recipient, TOKEN_PROGRAM, USDC));
  const keys = [
    { pubkey: payer, signer: o.payerSigner ?? true },
    { pubkey: ata, signer: false },
    { pubkey: addr(30), signer: false },
  ];
  const pre = o.usdcBefore === null ? [] : [{ accountIndex: 1, mint: USDC, owner: recipient, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: o.usdcBefore ?? "0", decimals: 6 } }];
  const post = [
    {
      accountIndex: 1,
      mint: o.destinationMint ?? USDC,
      owner: o.destinationOwner ?? recipient,
      programId: TOKEN_PROGRAM,
      uiTokenAmount: { amount: o.usdcAfter ?? "5000000", decimals: 6 },
    },
  ];
  if (o.inputMint) {
    pre.push({ accountIndex: 2, mint: o.inputMint, owner: payer, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: o.inputBefore ?? "1000", decimals: 9 } });
    post.push({ accountIndex: 2, mint: o.inputMint, owner: payer, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: o.inputAfter ?? "0", decimals: 9 } });
  }
  const fee = o.fee ?? 5000;
  const before = o.payerLamportsBefore ?? 2_000_000_000;
  const swapLamports = o.swapLamports ?? (o.inputMint ? 0 : 100_000_000);
  const extra = o.extraPayerDebit ?? 0;
  const after = o.payerLamportsAfter ?? before - swapLamports - fee - extra;
  const funded = before - after - fee;
  const defaults: ParsedInstruction[] =
    funded > 0 && !o.inputMint ? [sysTransfer(payer, TEMP_WSOL, funded - extra), initTokenAccount(TEMP_WSOL, WSOL_MINT, payer)] : [];
  const omit = new Set(o.omit ?? []);
  return {
    slot: 1,
    meta: {
      err: o.err ?? null,
      ...(omit.has("fee") ? {} : { fee }),
      ...(omit.has("innerInstructions") ? {} : { innerInstructions: o.innerInstructions ? [{ index: 0, instructions: o.innerInstructions }] : [] }),
      preBalances: [before, 0, 0],
      postBalances: [after, 0, 0],
      preTokenBalances: pre,
      postTokenBalances: post,
    },
    transaction: {
      signatures: [o.signature],
      message: {
        recentBlockhash: o.blockhash ?? BLOCKHASH,
        accountKeys: keys,
        ...(omit.has("instructions") ? {} : { instructions: o.instructions ?? [...defaults, ...(o.extraInstructions ?? [])] }),
      },
    },
  };
}

export interface RefundTxOpts {
  signature: string;
  merchant?: string;
  payer?: string;
  amount: bigint;
  blockhash?: string;
  err?: unknown;
  merchantSigner?: boolean;
  /** Amount that the merchant account actually lost. Defaults to `amount`. */
  merchantDebit?: bigint;
  destinationKey?: string;
  destinationOwner?: string;
}

/** Finalized parsed transaction for a USDC transfer from the merchant to the payer's USDC account. */
export async function refundTx(o: RefundTxOpts): Promise<ParsedTx> {
  const merchant = o.merchant ?? RECIPIENT;
  const payer = o.payer ?? PAYER;
  const merchantAta = await deriveAta(merchant, TOKEN_PROGRAM, USDC);
  const payerAta = o.destinationKey ?? (await deriveAta(payer, TOKEN_PROGRAM, USDC));
  const start = 50_000_000n;
  const bal = (accountIndex: number, owner: string, amount: bigint) => ({
    accountIndex,
    mint: USDC,
    owner,
    programId: TOKEN_PROGRAM,
    uiTokenAmount: { amount: amount.toString(), decimals: 6 },
  });
  return {
    slot: 2,
    meta: {
      err: o.err ?? null,
      preBalances: [2_000_000_000, 0, 0],
      postBalances: [1_999_995_000, 0, 0],
      preTokenBalances: [bal(1, merchant, start), bal(2, o.destinationOwner ?? payer, 0n)],
      postTokenBalances: [bal(1, merchant, start - (o.merchantDebit ?? o.amount)), bal(2, o.destinationOwner ?? payer, o.amount)],
    },
    transaction: {
      signatures: [o.signature],
      message: {
        recentBlockhash: o.blockhash ?? BLOCKHASH,
        accountKeys: [
          { pubkey: merchant, signer: o.merchantSigner ?? true },
          { pubkey: merchantAta, signer: false },
          { pubkey: payerAta, signer: false },
        ],
      },
    },
  };
}
