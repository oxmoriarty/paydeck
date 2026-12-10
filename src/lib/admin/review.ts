import { z } from "zod";
import type { DbRpc } from "../payments/store";
import { runReconcileAttempt, type PaymentDeps } from "../payments/service";
import { referenceSchema } from "../payments/schemas";
import { RpcError, type SolanaRpc } from "../solana/rpc";

export const REVIEW_ACTIONS = ["verified_successful", "verified_failed", "unresolved", "potentially_suspicious"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const ACTION_LABEL: Record<ReviewAction, string> = {
  verified_successful: "Verified successful",
  verified_failed: "Verified failed",
  unresolved: "Unresolved",
  potentially_suspicious: "Potentially suspicious",
};

/** An explanation and at least one evidence reference are mandatory for every decision. */
export const decisionSchema = z
  .object({
    action: z.enum(REVIEW_ACTIONS),
    explanation: z.string().trim().min(10).max(2000),
    evidenceRefs: z.array(z.string().trim().min(3).max(300)).min(1).max(10),
  })
  .strict();
export type DecisionInput = z.infer<typeof decisionSchema>;
export { referenceSchema };

export interface QueueItem {
  reference: string;
  signature: string | null;
  sender: string;
  recipient: string;
  expected_usdc_base_units: string | null;
  minimum_usdc_base_units: string | null;
  detected_usdc_base_units: string | null;
  input_mint: string;
  input_amount_base_units: string | null;
  settlement_mint: string;
  payment_type: "invoice" | "payment_request" | "username";
  verification_status: string;
  review_reason: string | null;
  last_attempt_at: string | null;
  last_attempt_outcome: string | null;
  reconcile_attempts: number;
  updated_at: string;
  latest_decision: ReviewAction | null;
}

export interface ReviewDetail {
  payment: Record<string, unknown> & { reference: string; status: string; signature: string | null };
  events: Record<string, unknown>[];
  attempts: Record<string, unknown>[];
  decisions: Record<string, unknown>[];
}

/** Thin wrapper over the admin SQL functions. Each one re-checks the admin id in the database. */
export class AdminReviewStore {
  constructor(private rpc: DbRpc) {}

  private async call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    return (await this.rpc(fn, args)) as T;
  }

  async isAdmin(userId: string): Promise<boolean> {
    return Boolean(await this.rpc("is_payment_admin", { p_user: userId }));
  }
  queue(adminId: string, limit = 50) {
    return this.call<QueueItem[]>("admin_review_queue", { p_admin: adminId, p_limit: limit });
  }
  detail(adminId: string, reference: string) {
    return this.call<ReviewDetail | null>("admin_review_detail", { p_admin: adminId, p_reference: reference });
  }
  reopen(adminId: string, reference: string) {
    return this.call<{ reopened: boolean; reason?: string; previous_failure_code?: string | null }>("admin_reopen_for_verification", {
      p_admin: adminId,
      p_reference: reference,
    });
  }
  restore(adminId: string, reference: string, failureCode: string | null) {
    return this.call<{ payment_status: string } | null>("admin_restore_review", { p_admin: adminId, p_reference: reference, p_failure_code: failureCode });
  }
  fail(adminId: string, reference: string) {
    return this.call<{ payment_status: string } | null>("admin_fail_reviewed_payment", { p_admin: adminId, p_reference: reference });
  }
  /** Fails the payment and appends the audit row in one database transaction. */
  failAndRecord(
    adminId: string,
    reference: string,
    a: { reason: string | null; explanation: string; evidenceRefs: string[]; detail: Record<string, unknown> },
  ) {
    return this.call<{ recorded: boolean; id: string }>("admin_fail_and_record", {
      p_admin: adminId,
      p_reference: reference,
      p_review_reason: a.reason,
      p_explanation: a.explanation,
      p_evidence_refs: a.evidenceRefs,
      p_detail: a.detail,
    });
  }
  /** Second explicit step after Verified failed: put a held invoice back on sale. */
  releaseHeldInvoice(adminId: string, reference: string, explanation: string) {
    return this.call<{ outcome: "released" | "not_held" | "not_found"; invoice_status?: string }>("admin_release_held_invoice", {
      p_admin: adminId,
      p_reference: reference,
      p_explanation: explanation,
    });
  }
  /** Atomic, idempotent release of an invoice held by a conclusively failed payment. Never writes Paid. */
  releaseFailedInvoice(
    adminId: string,
    reference: string,
    a: { signature: string | null; expectedVersion: string | null; reason: string; evidence: Record<string, unknown> },
  ) {
    return this.call<{ outcome: "released" | "already_released" | "rejected" | "not_found"; reason?: string; invoice_status?: string; decision_id?: string }>(
      "admin_release_failed_invoice",
      {
        p_admin: adminId,
        p_reference: reference,
        p_signature: a.signature,
        p_expected_version: a.expectedVersion,
        p_reason: a.reason,
        p_evidence: a.evidence,
      },
    );
  }
  /** Payments re-verified by an admin with no decision row afterwards (a crash between steps). */
  unrecordedReverifications(adminId: string) {
    return this.call<{ reference: string; status: string; reverified_at: string }[]>("admin_unrecorded_reverifications", { p_admin: adminId });
  }
  record(
    adminId: string,
    reference: string,
    a: { action: ReviewAction; resulting: string; reason: string | null; explanation: string; evidenceRefs: string[]; detail: Record<string, unknown> },
  ) {
    return this.call<{ recorded: boolean; reason?: string; id?: string }>("admin_record_review_decision", {
      p_admin: adminId,
      p_reference: reference,
      p_action: a.action,
      p_previous_status: "requires_review",
      p_resulting_status: a.resulting,
      p_review_reason: a.reason,
      p_explanation: a.explanation,
      p_evidence_refs: a.evidenceRefs,
      p_detail: a.detail,
    });
  }
}

export type DecisionResult =
  | { ok: true; resulting: "requires_review" | "confirmed" | "failed"; verification?: "confirmed" | "failed" | "inconclusive"; decisionId: string }
  | { ok: false; status: number; error: string; message: string };

const bad = (status: number, error: string, message: string): DecisionResult => ({ ok: false, status, error, message });

/**
 * Records an admin outcome. Verified successful and Verified failed never take the admin's word:
 * the payment is re-opened and the shared verification path (runReconcileAttempt, which reads the
 * finalized chain state and calls settle_payment) decides. Evidence that is not sufficient leaves
 * the payment in Requires Review. There is no code path here that writes Paid, settles an invoice
 * or refunds. Unresolved and Potentially suspicious only append an audit row.
 */
export async function decideReview(
  admin: AdminReviewStore,
  deps: PaymentDeps,
  adminId: string,
  reference: string,
  input: DecisionInput,
): Promise<DecisionResult> {
  const p = await deps.store.get(reference);
  if (!p) return bad(404, "not_found", "Payment not found.");
  if (p.payment_status !== "requires_review") return bad(409, "not_in_review", "Only payments in Requires Review can receive a decision.");
  const reason = p.failure_code;
  const record = async (resulting: string, detail: Record<string, unknown>): Promise<DecisionResult> => {
    const r = await admin.record(adminId, reference, {
      action: input.action,
      resulting,
      reason,
      explanation: input.explanation,
      evidenceRefs: input.evidenceRefs,
      detail,
    });
    if (!r.recorded || !r.id) return bad(409, r.reason ?? "not_recorded", "The decision could not be recorded.");
    return { ok: true, resulting: resulting as "requires_review" | "confirmed" | "failed", decisionId: r.id, verification: detail.verification as never };
  };

  if (input.action === "unresolved" || input.action === "potentially_suspicious") {
    return record("requires_review", {});
  }

  const opened = await admin.reopen(adminId, reference);
  if (!opened.reopened) return bad(409, "not_in_review", "Only payments in Requires Review can receive a decision.");
  let attempt: Awaited<ReturnType<typeof runReconcileAttempt>>;
  try {
    attempt = await runReconcileAttempt(deps, reference, "manual");
  } catch (e) {
    await admin.restore(adminId, reference, opened.previous_failure_code ?? null);
    throw e;
  }
  let after = await deps.store.get(reference);
  let verification: "confirmed" | "failed" | "inconclusive" = "inconclusive";
  if (after?.payment_status === "confirmed") verification = "confirmed";
  else if (after?.payment_status === "failed") verification = "failed";
  else if (after?.payment_status === "confirming") {
    // Temporary condition (not finalized, RPC unavailable, claim skipped). Cannot decide yet.
    await admin.restore(adminId, reference, opened.previous_failure_code ?? null);
    after = await deps.store.get(reference);
  } else if (after?.payment_status === "requires_review" && input.action === "verified_failed" && attempt.ran && attempt.result === "review") {
    // The shared verification could not confirm the payment and the evidence is permanent. The admin may close it as failed.
    // The state change and the audit row are one SQL transaction. The invoice stays held (funds may have arrived):
    // releasing it is a separate admin step (releaseHeldInvoice).
    const detail = { verification: "failed", attempt_ran: attempt.ran, attempt_outcome: attempt.outcome ?? attempt.skipped ?? null };
    const r = await admin.failAndRecord(adminId, reference, { reason, explanation: input.explanation, evidenceRefs: input.evidenceRefs, detail });
    return { ok: true, resulting: "failed", decisionId: r.id, verification: "failed" };
  }
  const resulting = after?.payment_status ?? "requires_review";
  return record(resulting, { verification, attempt_ran: attempt.ran, attempt_outcome: attempt.outcome ?? attempt.skipped ?? null });
}

/** A reason of 10 to 2000 characters is required. Nothing else is accepted from the client. */
export const releaseSchema = z.object({ reason: z.string().trim().min(10).max(2000) }).strict();
export type ReleaseInput = z.infer<typeof releaseSchema>;

export type ReleaseResult =
  | { ok: true; outcome: "released" | "already_released"; invoiceStatus: string | null }
  | { ok: false; status: number; error: string; message: string };

const RELEASE_MESSAGES: Record<string, string> = {
  not_an_invoice_payment: "This payment does not belong to an invoice.",
  invoice_settled: "The invoice is already settled and cannot be released.",
  invoice_cancelled: "The invoice was cancelled and cannot be released.",
  invoice_not_held: "The invoice is not held by this payment.",
  payment_not_releasable: "This payment is not in a state that allows release.",
  contradictory_success_evidence: "Stored evidence shows this payment may have succeeded. It cannot be released.",
  other_attempt_settled: "Another payment attempt already settled this invoice.",
  other_attempt_in_flight: "Another payment attempt for this invoice is still in progress.",
  no_signature: "This payment has no transaction signature, so a failure cannot be proven.",
  signature_mismatch: "The transaction signature does not match the payment.",
  stale_evidence: "The payment changed while the chain was being checked. Reload and try again.",
  evidence_rpc_unavailable: "Solana RPC is unavailable. Nothing was changed. Try again later.",
  evidence_not_finalized_or_unavailable: "The transaction is not available at finalized commitment yet. Nothing was changed.",
  evidence_ambiguous: "The chain data is incomplete. Nothing was changed.",
  evidence_tx_succeeded: "The transaction succeeded on chain. It cannot be released as failed.",
  evidence_status_contradicts: "The signature status does not show a failure. Nothing was changed.",
  evidence_signature_mismatch: "The chain returned a different transaction. Nothing was changed.",
  evidence_not_conclusive: "The failure could not be proven. Nothing was changed.",
};

const rejectStatus = (reason: string) => (reason === "evidence_rpc_unavailable" ? 503 : 409);

type ChainEvidence = { conclusive: boolean; reason?: string; commitment?: "finalized"; signature?: string; slot?: number; err?: string };

/**
 * The backend, not the admin, establishes the evidence: it re-reads the transaction at finalized
 * commitment. A timeout, a missing transaction, a pending status or any ambiguous answer is NOT
 * treated as a failure. Only a finalized transaction whose meta.err is set, with no contradicting
 * signature status, is conclusive. The database function then re-checks all state under row locks.
 * This function can never mark a payment or invoice Paid.
 */
export async function establishFailureEvidence(rpc: SolanaRpc, signature: string): Promise<ChainEvidence> {
  try {
    const tx = await rpc.getFinalizedTransaction(signature);
    if (!tx) return { conclusive: false, reason: "not_finalized_or_unavailable" };
    if (!tx.meta) return { conclusive: false, reason: "ambiguous" };
    if (tx.transaction.signatures[0] !== signature) return { conclusive: false, reason: "signature_mismatch" };
    if (tx.meta.err === null || tx.meta.err === undefined) return { conclusive: false, reason: "tx_succeeded" };
    const status = await rpc.getSignatureStatus(signature);
    if (status && (status.err === null || status.err === undefined)) return { conclusive: false, reason: "status_contradicts" };
    return { conclusive: true, commitment: "finalized", signature, slot: tx.slot, err: JSON.stringify(tx.meta.err).slice(0, 500) };
  } catch (e) {
    if (e instanceof RpcError) return { conclusive: false, reason: "rpc_unavailable" };
    throw e;
  }
}

export async function releaseFailedInvoice(
  admin: AdminReviewStore,
  rpc: SolanaRpc,
  adminId: string,
  reference: string,
  input: ReleaseInput,
): Promise<ReleaseResult> {
  const detail = await admin.detail(adminId, reference);
  if (!detail) return { ok: false, status: 404, error: "not_found", message: "Payment not found." };
  const signature = detail.payment.signature;
  const version = typeof detail.payment.updated_at === "string" ? detail.payment.updated_at : null;
  const evidence: ChainEvidence = signature ? await establishFailureEvidence(rpc, signature) : { conclusive: false, reason: "no_signature" };
  const r = await admin.releaseFailedInvoice(adminId, reference, { signature, expectedVersion: version, reason: input.reason, evidence });
  if (r.outcome === "not_found") return { ok: false, status: 404, error: "not_found", message: "Payment not found." };
  if (r.outcome === "rejected") {
    const reason = r.reason ?? "evidence_not_conclusive";
    return { ok: false, status: rejectStatus(reason), error: reason, message: RELEASE_MESSAGES[reason] ?? "The release was rejected. Nothing was changed." };
  }
  return { ok: true, outcome: r.outcome, invoiceStatus: r.invoice_status ?? null };
}
