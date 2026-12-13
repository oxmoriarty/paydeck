import { fromBaseUnitsString } from "../payments/amount";
import { usdc } from "./usdc";

/**
 * Token facts the SQL functions return next to an amount. `output_mint` is missing before the embedded wallets migration is
 * applied, and a missing mint means USDC. The server never creates a Send as is payment before the migration (see gateRecipientGets), so those databases only hold USDC amounts. `output_symbol` and `output_decimals` are only
 * present for a Send as is payment.
 */
export interface OutputToken {
  output_mint?: string | null;
  output_symbol?: string | null;
  output_decimals?: number | null;
}

export const isUsdcOutput = (t: OutputToken, usdcMint: string): boolean => !t.output_mint || t.output_mint === usdcMint;

const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

/** The received amount in the token it is measured in: USDC with two decimals, or the exact token amount with its symbol. */
export function receivedAmountText(units: string | null | undefined, t: OutputToken, usdcMint: string): string {
  if (units === null || units === undefined) return "";
  if (isUsdcOutput(t, usdcMint)) return usdc(units);
  const decimals = t.output_decimals;
  if (typeof decimals === "number" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 36) {
    return `${fromBaseUnitsString(units, decimals, decimals)} ${t.output_symbol ?? "tokens"}`;
  }
  return `${units} base units of token ${short(t.output_mint as string)}`;
}

/** Sum of the amounts that are USDC. Amounts in any other token are left out, since they are not USDC. */
export function sumUsdcOutputs(items: (OutputToken & { amount: string | null | undefined })[], usdcMint: string): string {
  let total = 0n;
  for (const i of items) if (i.amount && /^\d{1,30}$/.test(i.amount) && isUsdcOutput(i, usdcMint)) total += BigInt(i.amount);
  return total.toString();
}
