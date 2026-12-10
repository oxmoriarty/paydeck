import { StoreError, type DbRpc } from "../payments/store";
import type { PaymentRefunds, RefundRow, RefundStatus } from "./types";

export type CreateRefundResult =
  | { refund: RefundRow; signer_wallet_address: string; refundable_after: string }
  | { rejected: "not_found" | "not_refundable" | "invalid_amount" | "exceeds_refundable"; refundable?: string };

export interface RefundWithContext {
  refund: RefundRow;
  signer_wallet_address: string;
  payment_reference: string;
}

/** Thin typed wrapper over the Phase 5 SQL functions. Limits and state rules live in SQL. */
export class RefundStore {
  constructor(private rpc: DbRpc) {}

  async create(input: {
    originalReference: string;
    merchantUserId: string;
    amount: bigint;
    reference: string;
    blockhash: string;
    lastValidBlockHeight: bigint;
    expiresAt: string;
  }): Promise<CreateRefundResult> {
    return (await this.rpc("create_refund", {
      p_original_reference: input.originalReference,
      p_merchant: input.merchantUserId,
      p_amount: input.amount.toString(),
      p_reference: input.reference,
      p_blockhash: input.blockhash,
      p_last_valid: input.lastValidBlockHeight.toString(),
      p_expires_at: input.expiresAt,
    })) as CreateRefundResult;
  }

  async get(reference: string): Promise<RefundWithContext | null> {
    return ((await this.rpc("get_refund", { p_reference: reference })) as RefundWithContext | null) ?? null;
  }

  async forPayment(paymentReference: string): Promise<PaymentRefunds | null> {
    return ((await this.rpc("payment_refunds", { p_payment_reference: paymentReference })) as PaymentRefunds | null) ?? null;
  }

  async recordSubmission(reference: string, merchantUserId: string, signature: string) {
    return (await this.rpc("record_refund_submission", { p_reference: reference, p_merchant: merchantUserId, p_signature: signature })) as {
      applied: boolean;
      refund: RefundRow;
    } | null;
  }

  async transition(reference: string, from: RefundStatus[], to: "failed" | "requires_review" | "submitted", failureCode: string | null) {
    return (await this.rpc("transition_refund", { p_reference: reference, p_from: from, p_to: to, p_failure_code: failureCode })) as {
      applied: boolean;
      refund: RefundRow;
    } | null;
  }

  async settle(reference: string, verified: bigint) {
    return (await this.rpc("settle_refund", { p_reference: reference, p_verified: verified.toString() })) as {
      outcome: "settled" | "already_settled" | "not_settleable" | "mismatch";
      refund: RefundRow;
    } | null;
  }

  async listReconcilable(idleSeconds: number, limit: number) {
    return (await this.rpc("list_reconcilable_refunds", { p_idle_seconds: idleSeconds, p_limit: limit })) as {
      reference: string;
      status: RefundStatus;
    }[];
  }
}

export { StoreError };
