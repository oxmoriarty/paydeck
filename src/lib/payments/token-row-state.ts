import { tokenAmountForUsdc } from "./estimate";

export const INSUFFICIENT_BALANCE_TEXT = "Balance is not enough for this payment.";

export interface RowStateInput {
  held: boolean;
  spendableBaseUnits: string;
  decimals: number;
  priceUsd: string;
  /** Server side reasons already known (Token-2022 extension, frozen, liquidity, volume). */
  serverReason: string | null;
}

export type RowState = { selectable: true; reason: null } | { selectable: false; reason: string | null };

/**
 * Whether a token row can be chosen. Not held: inactive with no message (the zero balance says it).
 * Server reasons win, then a balance too small for the payment. This is a display estimate, the
 * server still runs the full eligibility and balance check when the order is created.
 */
export function rowState(row: RowStateInput, owedUsdcBaseUnits?: string): RowState {
  if (!row.held) return { selectable: false, reason: row.serverReason };
  if (row.serverReason) return { selectable: false, reason: row.serverReason };
  if (owedUsdcBaseUnits) {
    const need = tokenAmountForUsdc(BigInt(owedUsdcBaseUnits), row.priceUsd, row.decimals);
    if (need !== null && BigInt(row.spendableBaseUnits) < need) return { selectable: false, reason: INSUFFICIENT_BALANCE_TEXT };
  }
  return { selectable: true, reason: null };
}
