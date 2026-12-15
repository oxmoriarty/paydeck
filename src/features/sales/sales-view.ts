/** Framework-free rules for the Sales page: status pills, tabs and filters. */
import { INVOICE_STATUS_LABEL, type InvoiceStatus, type SalesView } from "@/lib/invoices/types";

export type SalesInvoice = SalesView["invoices"][number];

export type SalesTab = "all" | "paid" | "open" | "underpaid" | "draft" | "expired" | "cancelled";
export const SALES_TABS: { id: SalesTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "paid", label: INVOICE_STATUS_LABEL.paid },
  { id: "open", label: INVOICE_STATUS_LABEL.open },
  { id: "underpaid", label: INVOICE_STATUS_LABEL.underpaid },
  { id: "draft", label: INVOICE_STATUS_LABEL.draft },
  { id: "expired", label: INVOICE_STATUS_LABEL.expired },
  { id: "cancelled", label: INVOICE_STATUS_LABEL.cancelled },
];

export type DateRange = "7d" | "30d" | "all";
export const DATE_RANGES: { id: DateRange; label: string }[] = [
  { id: "7d", label: "Last 7 days" },
  { id: "30d", label: "Last 30 days" },
  { id: "all", label: "All time" },
];

/** Tinted background, text and dot classes per status, in the Paydeck palette. */
export function statusPill(status: InvoiceStatus): { label: string; className: string; dot: string } {
  const label = INVOICE_STATUS_LABEL[status];
  switch (status) {
    case "paid":
      return { label, className: "bg-primary/15 text-primary", dot: "bg-primary" };
    case "open":
    case "processing":
      return { label, className: "bg-accent/15 text-accent", dot: "bg-accent" };
    case "underpaid":
      return { label, className: "bg-amber-400/15 text-amber-300", dot: "bg-amber-300" };
    case "draft":
      return { label, className: "bg-zinc-500/20 text-zinc-300", dot: "bg-zinc-400" };
    case "expired":
      return { label, className: "bg-zinc-500/20 text-zinc-400", dot: "bg-zinc-500" };
    case "cancelled":
      return { label, className: "bg-danger/15 text-danger", dot: "bg-danger" };
  }
}

export function filterByTab<T extends { status: InvoiceStatus }>(invoices: T[], tab: SalesTab): T[] {
  return tab === "all" ? invoices : invoices.filter((i) => i.status === tab);
}

export function tabCounts(invoices: { status: InvoiceStatus }[]): Record<SalesTab, number> {
  const counts: Record<SalesTab, number> = { all: invoices.length, paid: 0, open: 0, underpaid: 0, draft: 0, expired: 0, cancelled: 0 };
  for (const i of invoices) if (i.status in counts) counts[i.status as SalesTab] += 1;
  return counts;
}

const DAY_MS = 86_400_000;

export function filterByRange<T extends { created_at: string }>(invoices: T[], range: DateRange, nowMs: number): T[] {
  if (range === "all") return invoices;
  const since = nowMs - (range === "7d" ? 7 : 30) * DAY_MS;
  return invoices.filter((i) => Date.parse(i.created_at) >= since);
}

/** Matches the description or the invoice number, ignoring case. */
export function filterBySearch<T extends { description: string; reference: string }>(invoices: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return invoices;
  return invoices.filter((i) => i.description.toLowerCase().includes(q) || i.reference.toLowerCase().includes(q));
}

export interface SummaryCard {
  id: "received" | "paid" | "open" | "review";
  label: string;
  value: string;
}

/** Stat cards from the existing summary. Needs review appears only when above zero. */
export function summaryCards(s: SalesView["summary"], receivedText: string): SummaryCard[] {
  const cards: SummaryCard[] = [
    { id: "received", label: "Received", value: receivedText },
    { id: "paid", label: "Paid", value: String(s.paid_invoices) },
    { id: "open", label: INVOICE_STATUS_LABEL.open, value: String(s.open_invoices) },
  ];
  if (s.needs_review > 0) cards.push({ id: "review", label: "Needs review", value: String(s.needs_review) });
  return cards;
}

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export function formatDate(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : dateFormat.format(t);
}
