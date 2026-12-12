export const PAYMENT_STATUSES = [
  "initiated",
  "awaiting_signature",
  "submitted",
  "confirming",
  "confirmed",
  "failed",
  "expired",
  "requires_review",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type VerificationStatus = "unverified" | "verified" | "mismatch";

/** Mirrors `public.payment_transition_allowed` in the migration. Kept in sync by a test. */
export const TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  initiated: ["awaiting_signature", "failed", "expired"],
  awaiting_signature: ["submitted", "failed", "expired"],
  submitted: ["confirming", "confirmed", "failed", "requires_review"],
  confirming: ["confirmed", "failed", "requires_review"],
  requires_review: ["confirming", "confirmed", "failed"],
  confirmed: [],
  failed: [],
  expired: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export const TERMINAL_STATUSES: readonly PaymentStatus[] = ["confirmed", "failed", "expired"];
/** States that still need on-chain reconciliation. */
export const IN_FLIGHT_STATUSES: readonly PaymentStatus[] = ["submitted", "confirming", "requires_review"];

/** Row as returned by the payment SQL functions (numeric columns arrive as strings). */
export interface PaymentRow {
  id: string;
  reference: string;
  payer_user_id: string | null;
  payer_wallet_address: string;
  recipient_user_id: string | null;
  recipient_wallet_address: string;
  invoice_id: string | null;
  input_mint: string;
  input_token_program: string;
  input_amount_base_units: string | null;
  output_mint: string;
  output_token_program: string;
  output_amount_base_units: string | null;
  output_usdc_value: string | null;
  jupiter_request_id: string | null;
  jupiter_router: string | null;
  transaction_signature: string | null;
  payment_status: PaymentStatus;
  verification_status: VerificationStatus;
  recent_blockhash: string | null;
  last_valid_block_height: string | null;
  order_expires_at: string | null;
  order_transaction: string | null;
  quote: unknown;
  /** Set for invoice payments: the minimum acceptable USDC settlement recorded with the order. */
  required_minimum_usdc_base_units?: string | null;
  submitted_at: string | null;
  confirmed_at: string | null;
  finalized_at: string | null;
  failure_code: string | null;
  failure_detail_safe: string | null;
  created_at: string;
  updated_at: string;
  /** Persisted reconciliation schedule (see retry-policy.ts). */
  reconcile_attempts: number;
  last_attempt_at: string | null;
  next_retry_at: string | null;
  last_error: string | null;
  reconcile_state: "pending" | "resolved" | "review";
}

const FAILURE_TEXT: Record<string, string> = {
  order_expired: "The order expired before it was signed. Start again for a fresh quote.",
  onchain_failure: "The transaction failed on Solana. No payment was made.",
  not_landed: "The transaction did not land before it expired. No payment was made.",
  jupiter_rejected: "The swap provider rejected the transaction. No payment was made.",
  execute_ambiguous: "We are checking the network to confirm what happened. Do not pay again yet.",
  order_insufficient: "This quote no longer covers the invoice minimum. Nothing was sent. Start again for a fresh quote.",
  order_blocked: "This invoice can no longer accept a payment. Nothing was sent.",
  reconcile_exhausted: "We could not confirm this payment on the network yet. Review is required.",
  invoice_unavailable: "The payment was received but the invoice could not accept it. Review is required.",
};

/** Client safe description for a failure code. Verification mismatches map to a generic review message. */
export function failureText(code: string | null): string | null {
  if (!code) return null;
  if (code.startsWith("verification_")) return "The on-chain result did not match this order. Review is required.";
  return FAILURE_TEXT[code] ?? "Something went wrong with this payment.";
}
