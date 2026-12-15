/**
 * Whether the Refund button is offered. Refunds exist only for merchant invoice payments:
 * a personal account never sees one, and a Normal Pay payment (no invoice) is never refundable, even for a merchant.
 */
export function canOfferRefund(input: {
  isRecipient: boolean;
  accountType: "personal" | "merchant" | null;
  hasInvoice: boolean;
  confirmed: boolean;
  verified: boolean;
  refundableBaseUnits: string;
}): boolean {
  return (
    input.isRecipient &&
    input.accountType === "merchant" &&
    input.hasInvoice &&
    input.confirmed &&
    input.verified &&
    BigInt(input.refundableBaseUnits) > 0n
  );
}
