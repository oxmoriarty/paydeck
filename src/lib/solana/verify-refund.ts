import { deriveAta } from "./ata";
import type { ParsedTx, SolanaRpc } from "./rpc";

export interface RefundExpectation {
  signature: string;
  /** Merchant wallet that must have signed and been debited. Server stored value. */
  merchantWallet: string;
  /** Verified payer wallet from the original payment. Server stored value. */
  recipientWallet: string;
  usdcMint: string;
  usdcTokenProgram: string;
  amountBaseUnits: bigint;
  /** Blockhash of the transaction the server built. Binds the on-chain transaction to this refund. */
  recentBlockhash: string | null;
}

export type RefundMismatch =
  | "signature_mismatch"
  | "merchant_not_signer"
  | "blockhash_mismatch"
  | "wrong_destination_account"
  | "destination_missing"
  | "amount_mismatch"
  | "source_not_debited";

export type RefundVerification =
  | { kind: "not_found" }
  | { kind: "pending"; confirmationStatus: string | null }
  | { kind: "failed_onchain" }
  | { kind: "mismatch"; reason: RefundMismatch; receivedBaseUnits?: bigint }
  | { kind: "verified"; receivedBaseUnits: bigint };

type Balances = NonNullable<ParsedTx["meta"]>["preTokenBalances"];
const amountAt = (list: Balances, idx: number) => {
  const e = (list ?? []).find((b) => b.accountIndex === idx);
  return e ? BigInt(e.uiTokenAmount.amount) : 0n;
};

/**
 * Pure analysis of a finalized parsed transaction against a refund. Every amount is read from
 * on-chain balances. The refund is verified only when the payer wallet's USDC account gained exactly
 * the refund amount and the merchant's USDC went down by at least that amount.
 */
export async function analyzeRefundTransaction(tx: ParsedTx, exp: RefundExpectation): Promise<RefundVerification> {
  if (tx.transaction.signatures[0] !== exp.signature) return { kind: "mismatch", reason: "signature_mismatch" };
  if (!tx.meta) return { kind: "pending", confirmationStatus: "finalized" };
  if (tx.meta.err !== null) return { kind: "failed_onchain" };

  const keys = tx.transaction.message.accountKeys;
  if (!keys.some((k) => k.pubkey === exp.merchantWallet && k.signer)) return { kind: "mismatch", reason: "merchant_not_signer" };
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
  const received = BigInt(post.uiTokenAmount.amount) - amountAt(tx.meta.preTokenBalances, ataIndex);
  if (received !== exp.amountBaseUnits) return { kind: "mismatch", reason: "amount_mismatch", receivedBaseUnits: received };

  const sum = (list: Balances) =>
    (list ?? [])
      .filter((b) => b.mint === exp.usdcMint && b.owner === exp.merchantWallet)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
  if (sum(tx.meta.preTokenBalances) - sum(tx.meta.postTokenBalances) < exp.amountBaseUnits) {
    return { kind: "mismatch", reason: "source_not_debited", receivedBaseUnits: received };
  }
  return { kind: "verified", receivedBaseUnits: received };
}

/** Only returns `verified` for a finalized, successful, matching transaction. */
export async function verifyFinalizedRefund(rpc: SolanaRpc, exp: RefundExpectation): Promise<RefundVerification> {
  const status = await rpc.getSignatureStatus(exp.signature);
  if (!status) return { kind: "not_found" };
  if (status.confirmationStatus !== "finalized") return { kind: "pending", confirmationStatus: status.confirmationStatus };
  const tx = await rpc.getFinalizedTransaction(exp.signature);
  if (!tx) return { kind: "pending", confirmationStatus: "finalized" };
  return analyzeRefundTransaction(tx, exp);
}
