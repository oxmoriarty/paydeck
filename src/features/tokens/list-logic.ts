/** Framework-free rules for the full Tokens page. Display only, nothing here decides a payment. */
import { parseDecimal, SCALE_DIGITS } from "@/lib/market/decimal";

type Searchable = { mint: string; symbol: string | null; name: string | null };

/**
 * The listed tokens whose name or symbol contains the query (case insensitive), or whose mint equals it.
 * An empty query keeps every row. Runs on the client on every keystroke.
 */
export function filterTokens<T extends Searchable>(rows: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => (r.name ?? "").toLowerCase().includes(q) || (r.symbol ?? "").toLowerCase().includes(q) || r.mint.toLowerCase() === q);
}

/** Search CoinGecko for other tokens only when nothing in the list matches a query of 2 or more characters (a mint address is longer). */
export function wantsOtherTokens(matchCount: number, query: string): boolean {
  return matchCount === 0 && query.trim().length >= 2;
}

/**
 * The value weighted 24 hour change of the whole list, in percent with 2 places. It needs every row to have
 * a value and a CoinGecko change. With any row missing one it is null, so a partial or invented number is never shown.
 * Each row's value 24 hours ago is its value divided by (1 + change / 100).
 */
export function weightedChange(rows: { fiatValue?: string; change24hPct?: number | null }[]): number | null {
  if (rows.length === 0) return null;
  let now = 0;
  let before = 0;
  for (const r of rows) {
    const v = parseDecimal(r.fiatValue);
    if (v === null || typeof r.change24hPct !== "number" || !Number.isFinite(r.change24hPct)) return null;
    const factor = 1 + r.change24hPct / 100;
    if (factor <= 0) return null;
    const value = Number(v) / 10 ** SCALE_DIGITS;
    now += value;
    before += value / factor;
  }
  if (!(before > 0)) return null;
  const pct = Math.round(((now - before) / before) * 10000) / 100;
  return pct === 0 ? 0 : pct;
}

export type ChangeView = { text: string; direction: "up" | "down" | "flat"; label: string };

/** "0.16%" with a direction and the spoken form ("up 0.16 percent"). Null in, null out: a missing change shows nothing. */
export function changeView(pct: number | null | undefined): ChangeView | null {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  const abs = Math.abs(pct).toFixed(2);
  const direction = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  return { text: `${abs}%`, direction, label: direction === "flat" ? "unchanged, 0.00 percent" : `${direction} ${abs} percent` };
}
