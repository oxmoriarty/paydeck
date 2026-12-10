import { fromBaseUnitsString } from "../payments/amount";

/** Exact USDC text from base units, always at least two decimals. */
export function usdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "";
  const s = fromBaseUnitsString(units, 6, 6);
  const [w, f = ""] = s.split(".");
  return `${w}.${f.padEnd(2, "0")} USDC`;
}
