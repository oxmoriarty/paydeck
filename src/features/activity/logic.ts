/** Framework-free rules for the Activity page: row labels, status, sign and colour, and local date grouping. */
import type { ActivityItem } from "@/lib/invoices/types";
import { receivedAmountText, isUsdcOutput } from "@/lib/format/received-amount";
import { fromBaseUnitsString } from "@/lib/payments/amount";

export const WRAPPED_SOL = "So11111111111111111111111111111111111111112";
const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

export type Tone = "in" | "out" | "muted";
export interface LogoView {
  symbol: string | null;
  imageUrl: string | null;
}
/** One row, ready to render. Everything is a string so it can be passed from the server to the client. */
export interface ActivityRowView {
  reference: string;
  createdAt: string;
  type: "Sent" | "Received";
  /** Counterparty, plus the invoice number for an invoice payment. */
  details: string;
  /** Token route of a Convert to USDC payment, for example "SOL -> USDC". Null otherwise. */
  route: string | null;
  statusLabel: string | null;
  tone: Tone;
  amount: string;
  /** Muted second line: the USDC the recipient got on a Convert to USDC payment. */
  secondary: string | null;
  /** Full address of a guest or plain wallet counterparty, for the copy control. Null when a Paydeck username is shown or the address is unknown. */
  copyAddress: string | null;
  /** The token the amount is in. */
  logo: LogoView;
  /** Both tokens of a Convert to USDC payment (from, to), for the phone list. Null otherwise. */
  routeLogos: [LogoView, LogoView] | null;
}

/** Null for a confirmed payment, so confirmed rows stay clean. */
export function statusLabel(status: string): string | null {
  switch (status) {
    case "confirmed":
      return null;
    case "initiated":
    case "awaiting_signature":
    case "submitted":
    case "confirming":
      return "Pending";
    case "failed":
      return "Failed";
    case "expired":
      return "Expired";
    case "requires_review":
      return "Needs review";
    case "underpaid":
      return "Underpaid";
    default:
      return status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  }
}

/** Incoming is green, outgoing is white. Anything not confirmed is muted: it is not completed money movement. */
export function rowTone(direction: "sent" | "received", status: string): Tone {
  if (status !== "confirmed") return "muted";
  return direction === "received" ? "in" : "out";
}

export const signFor = (direction: "sent" | "received"): "+" | "-" => (direction === "received" ? "+" : "-");

/** Who the other side is: a Paydeck username wins, then the short wallet address, then "Guest wallet". */
export function counterpartyName(a: Pick<ActivityItem, "counterparty_username" | "counterparty_address">): string {
  if (a.counterparty_username) return `@${a.counterparty_username}`;
  return a.counterparty_address ? short(a.counterparty_address) : "Guest wallet";
}

/** The address to offer for copying: only when no username is shown. */
export function copyableAddress(a: Pick<ActivityItem, "counterparty_username" | "counterparty_address">): string | null {
  return a.counterparty_username ? null : (a.counterparty_address ?? null);
}

export function counterpartyText(a: Pick<ActivityItem, "direction" | "counterparty_username" | "counterparty_address">): string {
  const who = counterpartyName(a);
  return `${a.direction === "sent" ? "To" : "From"}: ${who}`;
}

export function detailsText(a: Pick<ActivityItem, "direction" | "counterparty_username" | "counterparty_address" | "invoice_reference">): string {
  return a.invoice_reference ? `${counterpartyText(a)} · Invoice ${a.invoice_reference}` : counterpartyText(a);
}

/** Name, symbol and decimals of a token looked up at page load (CoinGecko for the first two, Solana RPC for decimals). */
export interface TokenDetails {
  symbol?: string | null;
  name?: string | null;
  decimals?: number | null;
}

/**
 * Symbol and decimals of the paying token. Details saved with the payment win, then SOL and USDC, then the lookup,
 * then the short mint (and no decimals, so no token amount is invented).
 */
function inputToken(a: ActivityItem, usdcMint: string, lookup: Record<string, TokenDetails>): { symbol: string; decimals: number | null } {
  const mint = a.input_mint;
  const known = mint === WRAPPED_SOL ? { symbol: "SOL", decimals: 9 } : mint === usdcMint ? { symbol: "USDC", decimals: 6 } : null;
  const found = lookup[mint];
  return {
    symbol: a.input_symbol || known?.symbol || found?.symbol || short(mint),
    decimals: a.input_decimals ?? known?.decimals ?? found?.decimals ?? null,
  };
}

function outputSymbol(a: ActivityItem, usdcMint: string): string {
  if (isUsdcOutput(a, usdcMint)) return "USDC";
  return a.output_symbol ?? short(a.output_mint as string);
}

/** True when the payer paid in a different token than the recipient received (Convert to USDC). */
export function isConversion(a: ActivityItem, usdcMint: string): boolean {
  return a.input_mint !== (a.output_mint || usdcMint);
}

/**
 * Builds the view of one row. `logos` maps a mint to its CoinGecko logo URL when known.
 * Nothing is invented: a missing amount shows "-" and an unknown paying token shows its short mint.
 */
export function buildRow(a: ActivityItem, usdcMint: string, logos: Record<string, string | null>, lookup: Record<string, TokenDetails> = {}): ActivityRowView {
  const tone = rowTone(a.direction, a.payment_status);
  const sign = signFor(a.direction);
  const outMint = a.output_mint || usdcMint;
  const outLogo: LogoView = { symbol: outputSymbol(a, usdcMint), imageUrl: logos[outMint] ?? null };
  const received = a.received_usdc_base_units ? receivedAmountText(a.received_usdc_base_units, a, usdcMint) : "";
  const conversion = a.direction === "sent" && isConversion(a, usdcMint);
  let amount = received ? `${sign}${received}` : "-";
  let secondary: string | null = null;
  let route: string | null = null;
  let routeLogos: [LogoView, LogoView] | null = null;
  let logo = outLogo;
  if (conversion) {
    const from = inputToken(a, usdcMint, lookup);
    const fromLogo: LogoView = { symbol: from.symbol, imageUrl: logos[a.input_mint] ?? null };
    route = `${from.symbol} -> ${outLogo.symbol}`;
    routeLogos = [fromLogo, outLogo];
    if (from.decimals !== null && a.input_amount_base_units && /^\d{1,30}$/.test(a.input_amount_base_units)) {
      amount = `-${fromBaseUnitsString(a.input_amount_base_units, from.decimals, from.decimals)} ${from.symbol}`;
      logo = fromLogo;
      if (received) secondary = `${received} received`;
    }
  }
  return {
    reference: a.reference,
    createdAt: a.created_at,
    type: a.direction === "sent" ? "Sent" : "Received",
    details: detailsText(a),
    copyAddress: copyableAddress(a),
    route,
    statusLabel: statusLabel(a.payment_status),
    tone,
    amount,
    secondary,
    logo,
    routeLogos,
  };
}

/** Mints worth a logo lookup, most recent first, capped so the page never makes many market calls. */
export function mintsForLogos(items: ActivityItem[], usdcMint: string, cap = 12): string[] {
  const seen = new Set<string>();
  for (const a of items) {
    seen.add(a.output_mint || usdcMint);
    if (a.direction === "sent" && isConversion(a, usdcMint)) seen.add(a.input_mint);
    if (seen.size >= cap) break;
  }
  return [...seen].slice(0, cap);
}

/** Paying mints of Convert to USDC rows whose decimals are not saved and not known, so Solana RPC must be asked. */
export function mintsNeedingDecimals(items: ActivityItem[], usdcMint: string, cap = 12): string[] {
  const seen = new Set<string>();
  for (const a of items) {
    if (seen.size >= cap) break;
    if (a.direction !== "sent" || !isConversion(a, usdcMint)) continue;
    if (a.input_decimals != null || a.input_mint === WRAPPED_SOL || a.input_mint === usdcMint) continue;
    seen.add(a.input_mint);
  }
  return [...seen];
}

/* Dates. All of these take the time zone so they can be tested. The browser passes its own. */

type Ymd = { y: number; m: number; d: number };
function ymd(ms: number, tz: string | undefined): Ymd {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(ms);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}
const dayNumber = (v: Ymd) => Math.floor(Date.UTC(v.y, v.m - 1, v.d) / 86_400_000);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "25 Mar", with the year added when it is not the current year. */
export function shortDate(iso: string, nowMs: number, tz?: string): string {
  const v = ymd(Date.parse(iso), tz);
  const cur = ymd(nowMs, tz);
  return `${v.d} ${MONTHS[v.m - 1]}${v.y === cur.y ? "" : ` ${v.y}`}`;
}

/** 24 hour local time, "14:10". */
export function timeText(iso: string, tz?: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(Date.parse(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

export const isToday = (iso: string, nowMs: number, tz?: string): boolean => dayNumber(ymd(Date.parse(iso), tz)) === dayNumber(ymd(nowMs, tz));

/** Desktop DATE column: the time for today, a short date otherwise. */
export function dateColumn(iso: string, nowMs: number, tz?: string): string {
  return isToday(iso, nowMs, tz) ? timeText(iso, tz) : shortDate(iso, nowMs, tz);
}

/** Phone section header: TODAY, YESTERDAY or a short date such as "25 MAR". */
export function groupLabel(iso: string, nowMs: number, tz?: string): string {
  const diff = dayNumber(ymd(nowMs, tz)) - dayNumber(ymd(Date.parse(iso), tz));
  if (diff === 0) return "TODAY";
  if (diff === 1) return "YESTERDAY";
  return shortDate(iso, nowMs, tz).toUpperCase();
}

/** Groups rows (already newest first) into consecutive sections by local day. */
export function groupRows<T extends { createdAt: string }>(rows: T[], nowMs: number, tz?: string): { label: string; rows: T[] }[] {
  const out: { label: string; key: number; rows: T[] }[] = [];
  for (const r of rows) {
    const key = dayNumber(ymd(Date.parse(r.createdAt), tz));
    const last = out[out.length - 1];
    if (last && last.key === key) last.rows.push(r);
    else out.push({ label: groupLabel(r.createdAt, nowMs, tz), key, rows: [r] });
  }
  return out.map(({ label, rows: r }) => ({ label, rows: r }));
}
