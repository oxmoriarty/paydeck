import { deriveAta, WRAPPED_SOL_MINT } from "./ata";
import type { ParsedTx, SolanaRpc } from "./rpc";

export interface VerificationExpectation {
  signature: string;
  /** Wallet that must have signed. Server stored value. */
  payerWallet: string;
  /** Server resolved recipient wallet. Never client supplied. */
  recipientWallet: string;
  usdcMint: string;
  usdcTokenProgram: string;
  inputMint: string;
  inputAmountBaseUnits: bigint;
  /** Blockhash of the order transaction, binds the on-chain transaction to this order. */
  recentBlockhash: string | null;
}

export type MismatchReason =
  | "signature_mismatch"
  | "payer_not_signer"
  | "blockhash_mismatch"
  | "destination_missing"
  | "wrong_destination_account"
  | "no_usdc_received"
  | "input_mismatch";

export type VerificationResult =
  | { kind: "not_found" }
  | { kind: "pending"; confirmationStatus: string | null }
  | { kind: "failed_onchain" }
  | { kind: "mismatch"; reason: MismatchReason }
  | { kind: "verified"; actualUsdcBaseUnits: bigint; inputSpentBaseUnits: bigint | null };

type TokenBalances = NonNullable<ParsedTx["meta"]>["preTokenBalances"];

function balance(entries: TokenBalances, idx: number): bigint | null {
  const e = (entries ?? []).find((b) => b.accountIndex === idx);
  return e ? BigInt(e.uiTokenAmount.amount) : null;
}

/**
 * Pure analysis of a finalized parsed transaction. Every amount comes from on-chain account data.
 * Nothing the client or Jupiter reported is trusted here.
 */
export async function analyzeFinalizedTransaction(tx: ParsedTx, exp: VerificationExpectation): Promise<VerificationResult> {
  if (tx.transaction.signatures[0] !== exp.signature) return { kind: "mismatch", reason: "signature_mismatch" };
  if (!tx.meta) return { kind: "pending", confirmationStatus: "finalized" };
  if (tx.meta.err !== null) return { kind: "failed_onchain" };

  const keys = tx.transaction.message.accountKeys;
  if (!keys.some((k) => k.pubkey === exp.payerWallet && k.signer)) return { kind: "mismatch", reason: "payer_not_signer" };
  if (exp.recentBlockhash && tx.transaction.message.recentBlockhash !== exp.recentBlockhash) {
    return { kind: "mismatch", reason: "blockhash_mismatch" };
  }

  const ata = await deriveAta(exp.recipientWallet, exp.usdcTokenProgram, exp.usdcMint);
  const ataIndex = keys.findIndex((k) => k.pubkey === ata);
  if (ataIndex < 0) return { kind: "mismatch", reason: "wrong_destination_account" };
  const post = (tx.meta.postTokenBalances ?? []).find((b) => b.accountIndex === ataIndex);
  if (
    !post ||
    post.mint !== exp.usdcMint ||
    post.owner !== exp.recipientWallet ||
    (post.programId !== undefined && post.programId !== exp.usdcTokenProgram)
  ) {
    return { kind: "mismatch", reason: "destination_missing" };
  }
  const before = balance(tx.meta.preTokenBalances, ataIndex) ?? 0n;
  const received = BigInt(post.uiTokenAmount.amount) - before;
  if (received <= 0n) return { kind: "mismatch", reason: "no_usdc_received" };

  let inputSpent: bigint | null = null;
  if (exp.inputMint === WRAPPED_SOL_MINT) {
    const idx = keys.findIndex((k) => k.pubkey === exp.payerWallet);
    const spent = BigInt(tx.meta.preBalances[idx] ?? 0) - BigInt(tx.meta.postBalances[idx] ?? 0);
    if (spent <= 0n) return { kind: "mismatch", reason: "input_mismatch" };
  } else {
    const sum = (list: TokenBalances) =>
      (list ?? [])
        .filter((b) => b.mint === exp.inputMint && b.owner === exp.payerWallet)
        .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
    const spent = sum(tx.meta.preTokenBalances) - sum(tx.meta.postTokenBalances);
    if (spent <= 0n || spent > exp.inputAmountBaseUnits) return { kind: "mismatch", reason: "input_mismatch" };
    inputSpent = spent;
  }
  return { kind: "verified", actualUsdcBaseUnits: received, inputSpentBaseUnits: inputSpent };
}

/** Looks the signature up on chain and only returns `verified` for a finalized, successful, matching transaction. */
export async function verifyFinalizedPayment(rpc: SolanaRpc, exp: VerificationExpectation): Promise<VerificationResult> {
  const status = await rpc.getSignatureStatus(exp.signature);
  if (!status) return { kind: "not_found" };
  if (status.confirmationStatus !== "finalized") return { kind: "pending", confirmationStatus: status.confirmationStatus };
  const tx = await rpc.getFinalizedTransaction(exp.signature);
  if (!tx) return { kind: "pending", confirmationStatus: "finalized" };
  return analyzeFinalizedTransaction(tx, exp);
}

/**
 * Recovery for a submission whose signature is unknown (the fee payer was not the taker, so the
 * signature only exists after Jupiter co-signs). Matches the order blockhash against the payer's
 * recent finalized transactions. Bounded: at most `maxLookups` transaction fetches.
 */
export async function locateSignatureByBlockhash(
  rpc: SolanaRpc,
  payerWallet: string,
  recentBlockhash: string,
  maxLookups = 10,
): Promise<string | null> {
  const sigs = await rpc.getRecentSignatures(payerWallet, maxLookups);
  for (const sig of sigs) {
    const tx = await rpc.getFinalizedTransaction(sig);
    if (tx && tx.transaction.message.recentBlockhash === recentBlockhash && tx.transaction.signatures[0] === sig) return sig;
  }
  return null;
}
