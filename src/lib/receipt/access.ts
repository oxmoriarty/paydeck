import type { ReceiptView } from "../invoices/types";
import { canView } from "../payments/access";
import { referenceSchema } from "../payments/schemas";

/**
 * The one access check for a receipt. The details page, the receipt view, the PNG and the PDF all call it.
 * Participants may read their receipt, and a guest payment (no payer account) is readable by whoever holds its
 * unguessable reference. Anything else, and anything malformed or unknown, is the same "not found" (null).
 */
export async function viewableReceipt(
  rawReference: string,
  userId: string | null,
  load: (reference: string) => Promise<ReceiptView | null>,
): Promise<ReceiptView | null> {
  const ref = referenceSchema.safeParse(rawReference);
  if (!ref.success) return null;
  const view = await load(ref.data);
  if (!view || !canView(view.payment, userId)) return null;
  return view;
}

/** True when the viewer is the account that received the payment. */
export function isRecipientOf(view: ReceiptView, userId: string | null): boolean {
  return userId !== null && view.payment.recipient_user_id === userId;
}
