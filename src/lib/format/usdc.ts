import { fromBaseUnitsString } from "../payments/amount";

/** Exact USDC text from base units, always at least two decimals. */
export function usdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "";
  const s = fromBaseUnitsString(units, 6, 6);
  const [w, f = ""] = s.split(".");
  return `${w}.${f.padEnd(2, "0")} USDC`;
}

/** Groups the whole part of "1234.50" as "1,234.50". */
export function groupWhole(text: string): string {
  const [whole, frac] = text.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac === undefined ? "" : `.${frac}`}`;
}

/** USDC base units to "12.40 USDC", rounded to the nearest cent (half up). Null when the input is not a plain integer. */
export function usdcTwoDecimals(units: string): string | null {
  if (!/^\d{1,30}$/.test(units)) return null;
  const t = ((BigInt(units) + 5_000n) / 10_000n).toString().padStart(3, "0");
  return `${groupWhole(`${t.slice(0, -2)}.${t.slice(-2)}`)} USDC`;
}
