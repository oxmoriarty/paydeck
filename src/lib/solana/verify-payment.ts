import { deriveAta, WRAPPED_SOL_MINT } from "./ata";
import { TOKEN_2022_PROGRAM } from "./mint-policy";
import type { ParsedTx, SolanaRpc } from "./rpc";
import { analyzePayerSide, DEFAULT_TOKEN_ACCOUNT_RENT, type EvidenceInsufficient, type EvidenceMismatch, type PayerEvidence } from "./tx-evidence";

export interface VerificationExpectation {
  signature: string;
  /** Wallet that must have signed. Server stored value. */
  payerWallet: string;
  /** Server resolved recipient wallet. Never client supplied. */
  recipientWallet: string;
  usdcMint: string;
  usdcTokenProgram: string;
  inputMint: string;
  /** Amount the Jupiter order authorized the payer to spend. The computed swap input may never exceed it. */
  inputAmountBaseUnits: bigint;
  /** Largest rent the payer may fund for the recipient's USDC account. Defaults to 165 byte token account rent. */
  maxAtaRentLamports?: bigint;
  /** Rent for each new payer owned token account left behind. Defaults to 165 byte token account rent. */
  ownedAccountRentLamports?: bigint;
  /** Blockhash of the order transaction, binds the on-chain transaction to this order. */
  recentBlockhash: string | null;
  /**
   * Send as is (a direct transfer of the exact token, no swap). `usdcMint` and `usdcTokenProgram` then name the token and its
   * program, `inputMint` the same token and `inputAmountBaseUnits` the most the payer may be debited (amount plus token fee).
   * `receivedBaseUnits` is what must reach the recipient. With `exactReceived` it must match exactly. A transfer fee token
   * (`exactReceived` false) may deliver more than planned when the fee turned out lower, never less.
   */
  sendAsIs?: { native: boolean; receivedBaseUnits: bigint; exactReceived: boolean };
}

/** Upper bound for the rent of a recipient Token-2022 account (ImmutableOwner and TransferFeeAmount extensions, 182 bytes). */
export const MAX_TOKEN_2022_ATA_RENT = 2_157_600n;

export type MismatchReason =
  | "signature_mismatch"
  | "payer_not_signer"
  | "blockhash_mismatch"
  | "destination_missing"
  | "wrong_destination_account"
  | "no_usdc_received"
  /** Send as is only. */
  | "no_amount_received"
  | "amount_mismatch"
  | EvidenceMismatch;

export type VerificationResult =
  | { kind: "not_found" }
  | { kind: "pending"; confirmationStatus: string | null }
  | { kind: "failed_onchain" }
  | { kind: "mismatch"; reason: MismatchReason }
  /** The transaction lacks the data needed to prove the payer side. Never Paid, goes to Requires Review. */
  | { kind: "insufficient_evidence"; reason: EvidenceInsufficient }
  | { kind: "verified"; actualUsdcBaseUnits: bigint; inputSpentBaseUnits: bigint; evidence: VerifiedEvidence };

/** Numbers derived from the chain, stored with the payment as verification evidence (strings, base units). */
export interface VerifiedEvidence {
  usdcMint: string;
  recipientUsdcAccount: string;
  usdcReceived: string;
  swapInput: string;
  feeLamports: string;
  ataRentLamports: string;
  ownedAccountRentLamports: string;
  netPayerDebitLamports: string;
}

const toEvidence = (e: PayerEvidence, exp: VerificationExpectation, ata: string, received: bigint): VerifiedEvidence => ({
  usdcMint: exp.usdcMint,
  recipientUsdcAccount: ata,
  usdcReceived: received.toString(),
  swapInput: e.swapInputBaseUnits.toString(),
  feeLamports: e.feeLamports.toString(),
  ataRentLamports: e.ataRentLamports.toString(),
  ownedAccountRentLamports: e.ownedAccountRentLamports.toString(),
  netPayerDebitLamports: e.netDebitLamports.toString(),
});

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

  // Without both token balance lists the received amount cannot be measured. A missing pre list would
  // otherwise read as a zero starting balance and credit the recipient's whole balance as received.
  if (!tx.meta.preTokenBalances || !tx.meta.postTokenBalances) return { kind: "insufficient_evidence", reason: "missing_balances" };

  if (exp.sendAsIs?.native) return analyzeNativeTransfer(tx, exp, exp.sendAsIs.receivedBaseUnits);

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
  if (received <= 0n) return { kind: "mismatch", reason: exp.sendAsIs ? "no_amount_received" : "no_usdc_received" };
  if (exp.sendAsIs && (exp.sendAsIs.exactReceived ? received !== exp.sendAsIs.receivedBaseUnits : received < exp.sendAsIs.receivedBaseUnits)) {
    return { kind: "mismatch", reason: "amount_mismatch" };
  }

  const payerSide = analyzePayerSide(tx, {
    payer: exp.payerWallet,
    recipientAta: ata,
    inputMint: exp.inputMint,
    wrappedSolMint: WRAPPED_SOL_MINT,
    authorizedInput: exp.inputAmountBaseUnits,
    maxAtaRentLamports: exp.maxAtaRentLamports ?? (exp.sendAsIs && exp.usdcTokenProgram === TOKEN_2022_PROGRAM ? MAX_TOKEN_2022_ATA_RENT : DEFAULT_TOKEN_ACCOUNT_RENT),
    ownedAccountRentLamports: exp.ownedAccountRentLamports ?? DEFAULT_TOKEN_ACCOUNT_RENT,
  });
  if (payerSide.kind === "mismatch") return { kind: "mismatch", reason: payerSide.reason };
  if (payerSide.kind === "insufficient") return { kind: "insufficient_evidence", reason: payerSide.reason };
  return {
    kind: "verified",
    actualUsdcBaseUnits: received,
    inputSpentBaseUnits: payerSide.evidence.swapInputBaseUnits,
    evidence: toEvidence(payerSide.evidence, exp, ata, received),
  };
}

/**
 * Send as is with native SOL: the recipient wallet's balance must grow by exactly the ordered lamports, and the payer must
 * lose exactly those lamports plus the network fee, with no token leaving the payer. Everything comes from chain balances.
 */
function analyzeNativeTransfer(tx: ParsedTx, exp: VerificationExpectation, expected: bigint): VerificationResult {
  const meta = tx.meta;
  if (!meta) return { kind: "insufficient_evidence", reason: "missing_balances" };
  const keys = tx.transaction.message.accountKeys;
  const payerIdx = keys.findIndex((k) => k.pubkey === exp.payerWallet);
  const recipientIdx = keys.findIndex((k) => k.pubkey === exp.recipientWallet);
  if (recipientIdx < 0) return { kind: "mismatch", reason: "destination_missing" };
  const [preP, postP, preR, postR] = [meta.preBalances[payerIdx], meta.postBalances[payerIdx], meta.preBalances[recipientIdx], meta.postBalances[recipientIdx]];
  if (payerIdx < 0 || preP === undefined || postP === undefined || preR === undefined || postR === undefined) return { kind: "insufficient_evidence", reason: "missing_balances" };
  const received = BigInt(postR) - BigInt(preR);
  if (received <= 0n) return { kind: "mismatch", reason: "no_amount_received" };
  if (received !== expected) return { kind: "mismatch", reason: "amount_mismatch" };
  const feePayer = keys[0]?.pubkey === exp.payerWallet;
  if (feePayer && meta.fee === undefined) return { kind: "insufficient_evidence", reason: "missing_fee" };
  const fee = feePayer ? BigInt(meta.fee ?? 0) : 0n;
  const net = BigInt(preP) - BigInt(postP);
  if (net !== fee + received) return { kind: "mismatch", reason: "unexplained_sol_debit" };
  for (const b of meta.preTokenBalances ?? []) {
    if (b.owner !== exp.payerWallet) continue;
    const after = (meta.postTokenBalances ?? []).filter((x) => x.owner === exp.payerWallet && x.mint === b.mint).reduce((a, x) => a + BigInt(x.uiTokenAmount.amount), 0n);
    const before = (meta.preTokenBalances ?? []).filter((x) => x.owner === exp.payerWallet && x.mint === b.mint).reduce((a, x) => a + BigInt(x.uiTokenAmount.amount), 0n);
    if (after < before) return { kind: "mismatch", reason: "unrelated_token_debit" };
  }
  return {
    kind: "verified",
    actualUsdcBaseUnits: received,
    inputSpentBaseUnits: received,
    evidence: {
      usdcMint: exp.usdcMint,
      recipientUsdcAccount: exp.recipientWallet,
      usdcReceived: received.toString(),
      swapInput: received.toString(),
      feeLamports: fee.toString(),
      ataRentLamports: "0",
      ownedAccountRentLamports: "0",
      netPayerDebitLamports: net.toString(),
    },
  };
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
