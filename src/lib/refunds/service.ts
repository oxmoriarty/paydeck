import { randomBytes } from "node:crypto";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { deriveAta, SPL_TOKEN_ACCOUNT_SIZE } from "../solana/ata";
import { RpcError, type SolanaRpc } from "../solana/rpc";
import { buildUsdcTransfer } from "../solana/transfer";
import { parseTransaction, sameBytes, TxParseError } from "../solana/transaction";
import { verifyFinalizedRefund } from "../solana/verify-refund";
import { StoreError, type PaymentStore } from "../payments/store";
import type { RefundStore } from "./store";
import { toRefundView, type RefundRow, type RefundView } from "./types";
import { logError } from "../log";

export const USDC_DECIMALS = 6;
/** How long the merchant has to sign. A blockhash cannot land after about two minutes, so this is a safe upper bound. */
export const REFUND_SIGNING_WINDOW_SECONDS = 300;

export interface RefundDeps {
  refunds: RefundStore;
  payments: Pick<PaymentStore, "get">;
  rpc: SolanaRpc;
  config: { usdcMint: string; usdcTokenProgram: string };
  now?: () => number;
}

export const REFUND_NOT_ALLOWED = "refund_not_allowed";

type Failure = { ok: false; status: number; error: string; message: string };
const fail = (status: number, error: string, message: string): Failure => ({ ok: false, status, error, message });

export interface CreatedRefund {
  ok: true;
  refund: RefundView;
  /** Unsigned transaction for the merchant wallet. The destination is the original verified payer wallet. */
  transaction: string;
  signerWallet: string;
  destinationWallet: string;
  /** Rent the merchant pays to create the payer's USDC account, in lamports. Null when the account exists. */
  accountCreationLamports: string | null;
  refundableAfterBaseUnits: string;
}

/** Creates a pending refund and the transaction the merchant wallet must sign. */
export async function createRefund(
  deps: RefundDeps,
  input: { merchantUserId: string; paymentReference: string; amountBaseUnits: bigint | "full" },
): Promise<CreatedRefund | Failure> {
  const { refunds, payments, rpc, config } = deps;
  const payment = await payments.get(input.paymentReference);
  // Same answer for "does not exist" and "belongs to someone else".
  if (!payment || payment.recipient_user_id !== input.merchantUserId) return fail(404, "not_found", "Payment not found.");
  // Refunds exist only for merchant invoice payments. Normal Pay payments are never refunded, even ones a merchant received.
  if (!payment.invoice_id) return fail(409, REFUND_NOT_ALLOWED, "Only invoice payments can be refunded.");
  if (payment.payment_status !== "confirmed" || payment.verification_status !== "verified") {
    return fail(409, "not_refundable", "Only a confirmed, verified payment can be refunded.");
  }

  // A Send as is payment delivered another token. Refunds are USDC transfers, so they are not offered for it.
  if (payment.output_mint !== config.usdcMint) return fail(409, "not_refundable", "Only a USDC payment can be refunded here.");

  let amount: bigint;
  if (input.amountBaseUnits === "full") {
    const summary = await refunds.forPayment(input.paymentReference);
    amount = BigInt(summary?.refundable_usdc_base_units ?? "0");
    if (amount <= 0n) return fail(409, "nothing_refundable", "Nothing is left to refund for this payment.");
  } else {
    amount = input.amountBaseUnits;
  }

  let blockhash: { blockhash: string; lastValidBlockHeight: bigint };
  let destinationExists: boolean;
  let sourceExists: boolean;
  let rent: bigint | null = null;
  try {
    blockhash = await rpc.getLatestBlockhash();
    const destAta = await deriveAta(payment.payer_wallet_address, config.usdcTokenProgram, config.usdcMint);
    const sourceAta = await deriveAta(payment.recipient_wallet_address, config.usdcTokenProgram, config.usdcMint);
    [destinationExists, sourceExists] = await Promise.all([rpc.accountExists(destAta), rpc.accountExists(sourceAta)]);
    if (!destinationExists) rent = await rpc.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE);
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "rpc_unavailable", "Solana is not reachable right now. Try again shortly.");
    throw e;
  }
  if (!sourceExists) return fail(409, "no_usdc_account", "Your wallet has no USDC account to refund from.");

  const now = (deps.now ?? Date.now)();
  const created = await refunds.create({
    originalReference: input.paymentReference,
    merchantUserId: input.merchantUserId,
    amount,
    reference: `ref_${randomBytes(18).toString("base64url")}`,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
    expiresAt: new Date(now + REFUND_SIGNING_WINDOW_SECONDS * 1000).toISOString(),
  });
  if ("rejected" in created) {
    if (created.rejected === "not_found") return fail(404, "not_found", "Payment not found.");
    if (created.rejected === "not_refundable") return fail(409, "not_refundable", "Only a confirmed, verified payment can be refunded.");
    if (created.rejected === "exceeds_refundable") {
      return fail(409, "exceeds_refundable", "That is more than is left to refund for this payment. Reload to see the refundable amount.");
    }
    return fail(400, "invalid_amount", "Enter a refund amount above zero.");
  }

  const built = await buildUsdcTransfer({
    sender: created.signer_wallet_address,
    recipient: created.refund.recipient_wallet_address,
    usdcMint: config.usdcMint,
    usdcTokenProgram: config.usdcTokenProgram,
    amountBaseUnits: amount,
    decimals: USDC_DECIMALS,
    recentBlockhash: blockhash.blockhash,
    createRecipientAta: !destinationExists,
  });
  return {
    ok: true,
    refund: toRefundView(created.refund),
    transaction: built.transactionBase64,
    signerWallet: created.signer_wallet_address,
    destinationWallet: created.refund.recipient_wallet_address,
    accountCreationLamports: rent === null ? null : rent.toString(),
    refundableAfterBaseUnits: created.refundable_after,
  };
}

export type RefundResult = { ok: true; refund: RefundView; verificationUnavailable?: boolean } | Failure;

/**
 * Independently verifies a refund against finalized chain data and moves its state. Nothing the
 * client reported counts: the signature only tells us where to look.
 */
export async function reconcileRefund(deps: RefundDeps, reference: string): Promise<RefundResult> {
  const { refunds, rpc, config } = deps;
  const found = await refunds.get(reference);
  if (!found) return fail(404, "not_found", "Refund not found.");
  const view = async (fallback: RefundRow) => toRefundView(((await refunds.get(reference))?.refund) ?? fallback);
  const r = found.refund;

  if (r.status === "confirmed" || r.status === "failed") return { ok: true, refund: toRefundView(r) };
  if (r.status === "pending") {
    if (r.order_expires_at && Date.parse(r.order_expires_at) <= (deps.now ?? Date.now)()) {
      await refunds.transition(reference, ["pending"], "failed", "order_expired");
    }
    return { ok: true, refund: await view(r) };
  }
  if (!r.transaction_signature) return { ok: true, refund: toRefundView(r) };

  try {
    const exp = {
      signature: r.transaction_signature,
      merchantWallet: found.signer_wallet_address,
      recipientWallet: r.recipient_wallet_address,
      usdcMint: config.usdcMint,
      usdcTokenProgram: config.usdcTokenProgram,
      amountBaseUnits: BigInt(r.amount_usdc_base_units),
      recentBlockhash: r.recent_blockhash,
    };
    let result = await verifyFinalizedRefund(rpc, exp);
    if (result.kind === "not_found" && r.recent_blockhash && !(await rpc.isBlockhashValid(r.recent_blockhash))) {
      // Re-check after the validity read so a transfer that landed just before expiry is not missed.
      result = await verifyFinalizedRefund(rpc, exp);
      if (result.kind === "not_found") {
        await refunds.transition(reference, ["submitted", "requires_review"], "failed", "not_landed");
        return { ok: true, refund: await view(r) };
      }
    }
    if (result.kind === "verified") {
      await refunds.settle(reference, result.receivedBaseUnits);
    } else if (result.kind === "failed_onchain") {
      await refunds.transition(reference, ["submitted", "requires_review"], "failed", "onchain_failure");
    } else if (result.kind === "mismatch") {
      logError("refund_verification_mismatch", { reason: result.reason });
      await refunds.transition(reference, ["submitted"], "requires_review", `verification_${result.reason}`);
    }
    return { ok: true, refund: await view(r) };
  } catch (e) {
    if (e instanceof RpcError) return { ok: true, refund: await view(r), verificationUnavailable: true };
    throw e;
  }
}

/** Records the signature the merchant wallet reported, then verifies it. */
export async function submitRefund(
  deps: RefundDeps,
  input: { reference: string; merchantUserId: string; signature: string | null },
): Promise<RefundResult> {
  const found = await deps.refunds.get(input.reference);
  if (!found || found.refund.merchant_user_id !== input.merchantUserId) return fail(404, "not_found", "Refund not found.");
  if (found.refund.status === "pending") {
    if (!input.signature) return fail(400, "signature_required", "The transaction signature is required.");
    try {
      const r = await deps.refunds.recordSubmission(input.reference, input.merchantUserId, input.signature);
      if (!r) return fail(404, "not_found", "Refund not found.");
      if (!r.applied && r.refund.status === "failed") {
        return fail(409, "order_expired", "The refund was not signed in time. Nothing was sent. Start a new refund.");
      }
    } catch (e) {
      if (e instanceof StoreError && e.code === "unique_violation") {
        return fail(409, "signature_in_use", "That signature is already used by another refund.");
      }
      throw e;
    }
  }
  return reconcileRefund(deps, input.reference);
}

/**
 * Embedded wallets sign without sending (Openfort sign-only), so the browser holds a signed transaction and no signature
 * is known yet. This accepts that signed transaction, and submits it from the SERVER, never through a public browser RPC.
 *
 * Nothing about the refund is decided by the client. The signed message must be byte for byte one of the two messages the
 * server itself builds from the stored refund (same merchant wallet, destination, amount, blockhash; with or without the
 * create-account instruction), and the one required signature must verify for the merchant wallet. Anything else is
 * refused and nothing is sent. After the send the normal path takes over: the signature is recorded and the refund is
 * confirmed only by independent finalized verification.
 */
export async function submitSignedRefund(
  deps: RefundDeps,
  input: { reference: string; merchantUserId: string; signedTransactionBase64: string },
): Promise<RefundResult> {
  const found = await deps.refunds.get(input.reference);
  if (!found || found.refund.merchant_user_id !== input.merchantUserId) return fail(404, "not_found", "Refund not found.");
  const r = found.refund;
  if (r.status !== "pending") return reconcileRefund(deps, input.reference);
  if (!r.recent_blockhash) return fail(409, "not_refundable", "This refund cannot be submitted.");
  if (r.order_expires_at && Date.parse(r.order_expires_at) <= (deps.now ?? Date.now)()) {
    await deps.refunds.transition(input.reference, ["pending"], "failed", "order_expired");
    return fail(409, "order_expired", "The refund was not signed in time. Nothing was sent. Start a new refund.");
  }

  let signed;
  try {
    signed = parseTransaction(input.signedTransactionBase64);
  } catch (e) {
    if (e instanceof TxParseError) return fail(400, "invalid_transaction", "The signed refund could not be read. Nothing was sent.");
    throw e;
  }
  const signer = found.signer_wallet_address;
  const sig = signed.signatures[0];
  const expectedKinds = [false, true];
  let matches = false;
  if (signed.numRequiredSignatures === 1 && signed.signatures.length === 1 && signed.accountKeys[0] === signer && sig) {
    for (const createRecipientAta of expectedKinds) {
      const built = await buildUsdcTransfer({
        sender: signer,
        recipient: r.recipient_wallet_address,
        usdcMint: deps.config.usdcMint,
        usdcTokenProgram: deps.config.usdcTokenProgram,
        amountBaseUnits: BigInt(r.amount_usdc_base_units),
        decimals: USDC_DECIMALS,
        recentBlockhash: r.recent_blockhash,
        createRecipientAta,
      });
      if (sameBytes(parseTransaction(built.transactionBase64).messageBytes, signed.messageBytes)) {
        matches = true;
        break;
      }
    }
  }
  if (!matches || !sig || !nacl.sign.detached.verify(signed.messageBytes, sig, bs58.decode(signer))) {
    logError("refund_signed_transaction_rejected", { reference: input.reference });
    return fail(400, "invalid_transaction", "The signed refund does not match this refund. Nothing was sent.");
  }

  const signature = bs58.encode(sig);
  // Record first, so a transaction that lands is always tracked and verified. A send that fails leaves the refund
  // submitted, and reconciliation fails it once the blockhash has expired without a landing.
  try {
    const rec = await deps.refunds.recordSubmission(input.reference, input.merchantUserId, signature);
    if (!rec) return fail(404, "not_found", "Refund not found.");
    if (!rec.applied && rec.refund.status === "failed") return fail(409, "order_expired", "The refund was not signed in time. Nothing was sent. Start a new refund.");
  } catch (e) {
    if (e instanceof StoreError && e.code === "unique_violation") return fail(409, "signature_in_use", "That signature is already used by another refund.");
    throw e;
  }
  try {
    await deps.rpc.sendTransaction(input.signedTransactionBase64);
  } catch (e) {
    if (e instanceof RpcError) {
      logError("refund_send_failed", { reference: input.reference });
      return fail(502, "send_failed", "The refund could not be sent to Solana. Check its status in a moment before trying again.");
    }
    throw e;
  }
  return reconcileRefund(deps, input.reference);
}

/** Sweeps submitted or expired refunds. Used by the protected sweep endpoint. */
export async function reconcileStaleRefunds(deps: RefundDeps, opts: { idleSeconds: number; limit: number }) {
  const rows = await deps.refunds.listReconcilable(opts.idleSeconds, opts.limit);
  let processed = 0;
  for (const row of rows) {
    try {
      await reconcileRefund(deps, row.reference);
      processed += 1;
    } catch {
      logError("refund_reconcile_failed", { reference: row.reference });
    }
  }
  return { found: rows.length, processed };
}
