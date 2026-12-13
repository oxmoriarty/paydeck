export type RefundStatus = "pending" | "submitted" | "confirmed" | "failed" | "requires_review";

export const REFUND_STATUS_LABEL: Record<RefundStatus, string> = {
  pending: "Waiting for your signature",
  submitted: "Submitted. Waiting for Solana to finalize",
  confirmed: "Refunded",
  failed: "Did not go through",
  requires_review: "Needs review",
};

/** Row shape returned by `refund_json`. Numeric columns are text. */
export interface RefundRow {
  reference: string;
  status: RefundStatus;
  recipient_wallet_address: string;
  amount_usdc_base_units: string;
  verified_amount_usdc_base_units: string | null;
  transaction_signature: string | null;
  recent_blockhash: string | null;
  order_expires_at: string | null;
  failure_code: string | null;
  created_at: string;
  submitted_at: string | null;
  confirmed_at: string | null;
  original_payment_id: string;
  merchant_user_id: string;
}

export interface PaymentRefunds {
  received_usdc_base_units: string | null;
  output_mint?: string | null;
  refunded_usdc_base_units: string;
  refundable_usdc_base_units: string;
  refunds: RefundRow[];
}

const FAILURE_TEXT: Record<string, string> = {
  order_expired: "The refund was not signed in time. Nothing was sent. You can start a new refund.",
  onchain_failure: "The refund transaction failed on Solana. Nothing was sent.",
  not_landed: "The refund transaction did not land before it expired. Nothing was sent.",
};

/** Client safe text. Verification mismatches never expose chain details. */
export function refundFailureText(code: string | null): string | null {
  if (!code) return null;
  if (code.startsWith("verification_")) return "The on-chain transfer did not match this refund. Review is required. Do not retry until it is resolved.";
  return FAILURE_TEXT[code] ?? "Something went wrong with this refund.";
}

/** Client safe projection. No blockhash, no internal ids. */
export function toRefundView(r: RefundRow) {
  return {
    reference: r.reference,
    status: r.status,
    destinationWallet: r.recipient_wallet_address,
    amountUsdcBaseUnits: r.amount_usdc_base_units,
    transactionSignature: r.transaction_signature,
    orderExpiresAt: r.order_expires_at,
    createdAt: r.created_at,
    confirmedAt: r.confirmed_at,
    failure: refundFailureText(r.failure_code),
  };
}
export type RefundView = ReturnType<typeof toRefundView>;
