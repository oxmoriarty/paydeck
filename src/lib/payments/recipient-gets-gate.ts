import type { RecipientGets } from "../account/preferences";

export type RecipientGetsGate = { ok: true; recipientGets: RecipientGets | undefined } | { ok: false };

/**
 * Send as is stores token units in `output_usdc_value`, which only the readers from the embedded wallets migration understand.
 * Before that migration is applied every order therefore converts to USDC, whatever the client asks for. A request that can only
 * be a direct transfer (references or a memo) cannot fall back and is refused.
 */
export async function gateRecipientGets(requested: RecipientGets | undefined, hasExtras: boolean, sendAsIsAvailable: () => Promise<boolean>): Promise<RecipientGetsGate> {
  if (requested !== "send_as_is") return { ok: true, recipientGets: requested };
  if (await sendAsIsAvailable()) return { ok: true, recipientGets: requested };
  if (hasExtras) return { ok: false };
  return { ok: true, recipientGets: "convert_usdc" };
}
