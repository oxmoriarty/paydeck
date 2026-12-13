import type { RecipientGets } from "../account/preferences";

export type RecipientGetsGate = { ok: true; recipientGets: RecipientGets | undefined } | { ok: false };

/**
 * Send as is stores token units in `output_usdc_value`, which only the readers from the embedded wallets migration understand.
 * The payer's choice is never changed silently: when Send as is is requested and not available (the migration is not applied or
 * the check failed), the request is refused and nothing is built. The caller answers 409 `send_as_is_unavailable`.
 */
export async function gateRecipientGets(requested: RecipientGets | undefined, sendAsIsAvailable: () => Promise<boolean>): Promise<RecipientGetsGate> {
  if (requested !== "send_as_is") return { ok: true, recipientGets: requested };
  if (await sendAsIsAvailable()) return { ok: true, recipientGets: requested };
  return { ok: false };
}
