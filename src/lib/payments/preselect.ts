import { parseSolanaAddress } from "@/lib/solana/address";
import type { PillToken } from "./amount-box";

/**
 * Framework free rules for opening Pay with a token already chosen (the Pay button on the Tokens page).
 * Display decisions only. The server still checks eligibility, balance and the quote when the order is created.
 */

/** The `token` query value, only when it is exactly a base58 32 byte Solana address (no spaces, no list). Anything else is ignored. */
export function parsePreferredToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const address = parseSolanaAddress(raw);
  return address !== null && address === raw ? address : null;
}

/** The link target for the Pay button on a Tokens page row. */
export function payTokenHref(mint: string): string {
  return `/app/pay?token=${encodeURIComponent(mint)}`;
}

export type PortfolioRow = {
  mint: string;
  symbol: string | null;
  spendableBaseUnits: string;
  spendableText: string;
  unsupported: { message: string }[];
};

/** A held row that can be paid with: no unsupported reason and something spendable. */
export function isActiveRow(row: Pick<PortfolioRow, "spendableBaseUnits" | "unsupported">): boolean {
  return row.unsupported.length === 0 && /^\d+$/.test(row.spendableBaseUnits) && BigInt(row.spendableBaseUnits) > 0n;
}

export type Preselection<R extends PortfolioRow = PortfolioRow> =
  | { kind: "none" }
  | { kind: "select"; row: R }
  | { kind: "fallback"; symbol: string | null; reason: string | null };

/**
 * What to do with the preferred mint once the portfolio is loaded. No preference, or USDC itself, keeps the default.
 * A held, selectable token is selected. A token that is missing or inactive falls back to USDC with a note.
 */
export function decidePreselection<R extends PortfolioRow>(preferredMint: string | null, rows: R[], usdcMint: string): Preselection<R> {
  if (!preferredMint || preferredMint === usdcMint) return { kind: "none" };
  const same = rows.filter((r) => r.mint === preferredMint);
  const active = same.find(isActiveRow);
  if (active) return { kind: "select", row: active };
  const first = same[0];
  if (!first) return { kind: "fallback", symbol: null, reason: null };
  return { kind: "fallback", symbol: first.symbol, reason: first.unsupported[0]?.message ?? "No spendable balance." };
}

/** The one short note shown under the Amount box when the preferred token could not be selected. */
export function preselectNote(symbol: string | null, reason: string | null): string {
  if (!symbol) return "That token can't be used to pay.";
  const why = reason ? reason.trim() : "";
  if (!why) return `${symbol} can't be used to pay.`;
  return `${symbol} can't be used to pay: ${/[.!?]$/.test(why) ? why : `${why}.`}`;
}

/** The eligibility answer for the preselected token. A rejection that is only about the amount keeps the token (the shortfall message covers it). */
export function decideAfterEligibility(reasons: { code?: string; message: string }[], status: string): { kind: "keep" } | { kind: "fallback"; reason: string } {
  if (status !== "rejected") return { kind: "keep" };
  const other = reasons.find((r) => r.code !== "INSUFFICIENT_BALANCE");
  return other ? { kind: "fallback", reason: other.message } : { kind: "keep" };
}

/** The chosen token with the balance from the latest portfolio, so a top up shows without choosing again. */
export function refreshChosen(chosen: PillToken | null, rows: PortfolioRow[]): PillToken | null {
  if (!chosen) return chosen;
  const row = rows.find((r) => r.mint === chosen.mint && isActiveRow(r));
  return row ? { ...chosen, spendableBaseUnits: row.spendableBaseUnits, spendableText: row.spendableText } : chosen;
}
