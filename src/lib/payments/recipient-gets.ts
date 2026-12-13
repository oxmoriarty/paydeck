import { WRAPPED_SOL_MINT } from "../solana/ata";
import { div, parseDecimal, SCALE_DIGITS } from "../market/decimal";
import type { RecipientGets } from "../account/preferences";

/** Labels of the two choices, shared by the Settings control and the segmented control under the Amount box. */
export const RECIPIENT_GETS_OPTIONS: { value: RecipientGets; label: string }[] = [
  { value: "send_as_is", label: "Send as is" },
  { value: "convert_usdc", label: "Convert to USDC" },
];

/**
 * Whether the choice applies. Only a non USDC token has one, and an invoice always settles in USDC, so neither
 * USDC nor an invoice shows the control.
 */
export function showRecipientGets(p: { tokenMint: string | null; usdcMint: string; invoice: boolean }): boolean {
  return !p.invoice && p.tokenMint !== null && p.tokenMint !== p.usdcMint;
}

/** Native SOL is paid as a system transfer. Its mint in Paydeck is the wrapped SOL mint. */
export const isNativeSolMint = (mint: string) => mint === WRAPPED_SOL_MINT;

const ONE = 10n ** BigInt(SCALE_DIGITS);

/**
 * Exact token base units worth `usdcBaseUnits` at `priceUsd`, rounded UP so the recipient is never shorted by rounding.
 * No slippage buffer: Send as is is a direct transfer of exactly this amount. Null when the price or amount is unusable.
 */
export function tokenBaseUnitsForUsdc(usdcBaseUnits: bigint, priceUsd: string, tokenDecimals: number): bigint | null {
  const price = parseDecimal(priceUsd);
  if (price === null || price === 0n || usdcBaseUnits <= 0n) return null;
  const usd = (usdcBaseUnits * ONE) / 10n ** 6n;
  const tokens = div(usd, price);
  const base = (tokens * 10n ** BigInt(tokenDecimals) + ONE - 1n) / ONE;
  return base > 0n ? base : null;
}
