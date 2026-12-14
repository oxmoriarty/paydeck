import type { AttemptTrigger } from "./retry-policy";
import type { PaymentRow, PaymentStatus, VerificationStatus } from "./types";

/** Calls a SQL function with named `p_*` arguments. Supabase RPC in production, PGlite in tests. */
export type DbRpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export class StoreError extends Error {
  constructor(
    public code: "unique_violation" | "db_error" | "rejected",
    /** For `rejected`: the SQL reason, for example invoice_unavailable. */
    public detail?: string,
  ) {
    super(code);
  }
}

export interface Applied {
  applied: boolean;
  payment: PaymentRow;
  /** Set by record_submission when an invoice or request no longer accepts this payment. */
  blocked?: "invoice_unavailable";
}

export interface SettleResult {
  outcome: "settled" | "already_settled" | "invoice_conflict" | "minimum_unknown" | "not_settleable";
  payment: PaymentRow;
  invoice_status: string | null;
  /** paid | underpaid for invoice and request payments. Absent for plain username payments. */
  settlement_result?: "paid" | "underpaid" | null;
  /** expected, actual, tolerance and minimum, as stored in payments.settlement_evidence. */
  settlement?: Record<string, unknown>;
}

export interface NewPayment {
  reference: string;
  payer_user_id: string | null;
  payer_wallet_address: string;
  recipient_user_id: string | null;
  recipient_wallet_address: string;
  invoice_id?: string | null;
  input_mint: string;
  input_token_program: string;
  input_amount_base_units: string;
  output_mint: string;
  output_token_program: string;
  jupiter_request_id: string;
  jupiter_router: string;
  recent_blockhash: string;
  last_valid_block_height: string | null;
  order_expires_at: string;
  order_transaction: string;
  quote: unknown;
  /** Server derived minimum for invoice and request payments. Fixed at order time, never from the client. */
  required_target_usdc_base_units?: string | null;
  required_minimum_usdc_base_units?: string | null;
  /** The paying token's identity, saved with the payment for Activity. Optional: older rows and unknown values stay null. */
  input_symbol?: string | null;
  input_name?: string | null;
  input_decimals?: number | null;
}

/** Thin typed wrapper over the payment SQL functions. All state rules live in SQL. */
export class PaymentStore {
  constructor(private rpc: DbRpc) {}

  async claimIdempotency(scope: string, key: string, hash: string) {
    const r = (await this.rpc("claim_idempotency", { p_scope: scope, p_key: key, p_hash: hash })) as {
      created: boolean;
      request_hash: string;
      response_reference: string | null;
    };
    return { created: r.created, requestHash: r.request_hash, responseReference: r.response_reference };
  }

  async completeIdempotency(scope: string, key: string, reference: string) {
    await this.rpc("complete_idempotency", { p_scope: scope, p_key: key, p_reference: reference });
  }

  async releaseIdempotency(scope: string, key: string) {
    await this.rpc("release_idempotency", { p_scope: scope, p_key: key });
  }

  async createPayment(input: NewPayment): Promise<PaymentRow> {
    const r = (await this.rpc("create_payment", { p: input })) as PaymentRow | { rejected: string };
    if ("rejected" in r) throw new StoreError("rejected", r.rejected);
    return r;
  }

  async get(reference: string): Promise<PaymentRow | null> {
    return ((await this.rpc("get_payment", { p_reference: reference })) as PaymentRow | null) ?? null;
  }

  async transition(
    reference: string,
    from: PaymentStatus[],
    to: PaymentStatus,
    event: string,
    opts: {
      meta?: Record<string, unknown>;
      failureCode?: string;
      verification?: VerificationStatus;
      evidence?: Record<string, unknown>;
    } = {},
  ): Promise<Applied | null> {
    return (await this.rpc("transition_payment", {
      p_reference: reference,
      p_from: from,
      p_to: to,
      p_event: event,
      p_meta: opts.meta ?? {},
      p_failure_code: opts.failureCode ?? null,
      p_failure_safe: null,
      p_verification: opts.verification ?? null,
      p_evidence: opts.evidence ?? null,
    })) as Applied | null;
  }

  async recordSubmission(reference: string, signature: string | null, meta: Record<string, unknown> = {}): Promise<Applied | null> {
    return (await this.rpc("record_submission", { p_reference: reference, p_signature: signature, p_meta: meta })) as Applied | null;
  }

  async attachSignature(reference: string, signature: string, meta: Record<string, unknown> = {}): Promise<Applied | null> {
    return (await this.rpc("attach_signature", { p_reference: reference, p_signature: signature, p_meta: meta })) as Applied | null;
  }

  async settle(reference: string, actualUsdc: bigint, meta: Record<string, unknown> = {}): Promise<SettleResult | null> {
    return (await this.rpc("settle_payment", {
      p_reference: reference,
      p_actual_usdc: actualUsdc.toString(),
      p_meta: meta,
    })) as SettleResult | null;
  }

  async listReconcilable(idleSeconds: number, limit: number) {
    return (await this.rpc("list_reconcilable_payments", { p_idle_seconds: idleSeconds, p_limit: limit })) as {
      reference: string;
      payment_status: PaymentStatus;
    }[];
  }

  /** Atomic claim of one payment for one reconciliation attempt. See claim_payment_reconcile. */
  async claimReconcile(reference: string, leaseSeconds: number) {
    return (await this.rpc("claim_payment_reconcile", { p_reference: reference, p_lease_seconds: leaseSeconds })) as
      | { claimed: true; attempt_no: number; payment: PaymentRow }
      | { claimed: false; reason: "not_found" | "not_eligible" | "leased" | "not_due"; payment?: PaymentRow };
  }

  async finishReconcile(
    reference: string,
    attemptNo: number,
    source: AttemptTrigger,
    result: "retry" | "resolved" | "review",
    outcome: string,
    delaySeconds: number | null,
    detail: Record<string, unknown> = {},
  ): Promise<PaymentRow | null> {
    return (await this.rpc("finish_payment_reconcile", {
      p_reference: reference,
      p_attempt_no: attemptNo,
      p_source: source,
      p_result: result,
      p_outcome: outcome,
      p_delay_seconds: delaySeconds,
      p_detail: detail,
    })) as PaymentRow | null;
  }

  async listDueReconciliations(limit: number) {
    return (await this.rpc("list_due_payment_reconciliations", { p_limit: limit })) as { reference: string; payment_status: PaymentStatus }[];
  }

  async listExpiredUnsigned(limit: number) {
    return (await this.rpc("list_expired_unsigned_payments", { p_limit: limit })) as { reference: string; payment_status: PaymentStatus }[];
  }
}
