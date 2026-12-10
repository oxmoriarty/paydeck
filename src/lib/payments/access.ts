import type { PaymentRow } from "./types";

/**
 * Who may read or reconcile a payment. Participants always. A guest payment (no payer account) is
 * also available to whoever holds its unguessable reference, which is how a guest sees a confirmation.
 */
export function canView(payment: Pick<PaymentRow, "payer_user_id" | "recipient_user_id">, userId: string | null): boolean {
  if (payment.payer_user_id === null) return true;
  return userId !== null && (payment.payer_user_id === userId || payment.recipient_user_id === userId);
}
