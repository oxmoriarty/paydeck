"use client";

import { DataAttribution } from "@/components/data-attribution";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ExternalLink, FileText, Plus, Search } from "lucide-react";
import { RefreshButton } from "./refresh-button";
import { formatMinor } from "@/lib/invoices/currency";
import { usdcTwoDecimals } from "@/lib/format/usdc";
import {
  DATE_RANGES,
  SALES_TABS,
  filterByRange,
  filterBySearch,
  filterByTab,
  formatDate,
  statusPill,
  tabCounts,
  type DateRange,
  type SalesInvoice,
  type SalesTab,
} from "./sales-view";

export interface SalesListProps {
  invoices: SalesInvoice[];
  nowMs: number;
  /** Stat cards, already formatted on the server. */
  cards: { id: string; label: string; value: string; sub?: string; note?: string }[];
}

const primaryBtn =
  "press inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-text hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const field =
  "min-h-11 rounded-full border border-border bg-surface px-4 text-sm text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function Pill({ status }: { status: SalesInvoice["status"] }) {
  const p = statusPill(status);
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${p.className}`}>
      <span className={`size-1.5 rounded-full ${p.dot}`} aria-hidden />
      {p.label}
    </span>
  );
}

export function SalesList({ invoices, nowMs, cards }: SalesListProps) {
  const [tab, setTab] = useState<SalesTab>("all");
  const [range, setRange] = useState<DateRange>("all");
  const [query, setQuery] = useState("");
  const counts = useMemo(() => tabCounts(invoices), [invoices]);
  const shown = useMemo(
    () => filterByTab(filterBySearch(filterByRange(invoices, range, nowMs), query), tab),
    [invoices, range, nowMs, query, tab],
  );
  const filtered = tab !== "all" || range !== "all" || query.trim() !== "";
  const clear = () => {
    setTab("all");
    setRange("all");
    setQuery("");
  };
  const newInvoice = (cls: string) => (
    <Link href="/app/invoices" className={`${primaryBtn} ${cls}`}>
      <Plus className="size-4" aria-hidden />
      New invoice
    </Link>
  );

  return (
    <>
      <div className="hidden items-center justify-end md:flex">
        <div className="flex items-center gap-2">
          <RefreshButton />
          {newInvoice("")}
        </div>
      </div>

      <ul className="grid w-full grid-cols-2 gap-3 md:auto-cols-fr md:grid-flow-col md:grid-cols-none">
        {cards.map((c) => (
          <li key={c.id} className="min-w-0 rounded-2xl border border-border bg-surface p-4 [&:last-child:nth-child(odd)]:col-span-2 md:[&:last-child:nth-child(odd)]:col-span-1">
            <p className="text-xs uppercase tracking-wide text-muted">{c.label}</p>
            <p className="mt-1 whitespace-nowrap text-base font-semibold tabular-nums min-[400px]:text-lg md:text-base lg:text-xl">{c.value}</p>
            {c.sub && <p className="mt-0.5 whitespace-nowrap text-xs tabular-nums text-muted">{c.sub}</p>}
            {c.note && <p className="mt-0.5 text-xs text-muted">{c.note}</p>}
          </li>
        ))}
      </ul>
      <DataAttribution />

      <div className="md:hidden">{newInvoice("w-full")}</div>

      {invoices.length === 0 ? (
        <div className="space-y-4 rounded-2xl border border-border bg-surface p-8 text-center">
          <p className="text-sm text-muted">No sales yet.</p>
          {newInvoice("")}
        </div>
      ) : (
        <>
          <div role="tablist" aria-label="Invoice status" className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:px-0">
            {SALES_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`min-h-11 shrink-0 rounded-full px-4 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  tab === t.id ? "bg-surface font-semibold text-fg" : "text-muted hover:text-fg"
                }`}
              >
                {t.label} <span className="tabular-nums text-muted">{counts[t.id]}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <select aria-label="Date range" className={field} value={range} onChange={(e) => setRange(e.target.value as DateRange)}>
              {DATE_RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
            <label className="relative min-w-0 flex-1 basis-48">
              <span className="sr-only">Search invoices</span>
              <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search invoices"
                className={`${field} w-full pl-10`}
              />
            </label>
          </div>

          {shown.length === 0 ? (
            <div className="space-y-2 rounded-2xl border border-border bg-surface p-8 text-center">
              <p className="text-sm text-muted">No invoices match.</p>
              {filtered && (
                <button type="button" onClick={clear} className="min-h-11 text-sm underline">
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="hidden overflow-hidden rounded-2xl border border-border bg-surface md:block">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                      <th className="px-5 py-3 font-medium">Invoice</th>
                      <th className="px-5 py-3 font-medium">Total</th>
                      <th className="px-5 py-3 font-medium">Date</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 text-right font-medium">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {shown.map((i) => (
                      <tr key={i.reference} className="h-[68px] hover:bg-border/40">
                        <td className="px-5 py-3">
                          <p className="font-medium">{i.description}</p>
                          <p className="text-xs text-muted">{i.reference}</p>
                        </td>
                        <td className="px-5 py-3 tabular-nums">
                          <p className="font-semibold">{formatMinor(i.amount_minor, i.currency_code)}</p>
                          {i.status === "paid" && i.received_usdc_base_units && <p className="text-xs text-muted">{usdcTwoDecimals(i.received_usdc_base_units)}</p>}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-muted">{formatDate(i.created_at)}</td>
                        <td className="px-5 py-3">
                          <Pill status={i.status} />
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex justify-end gap-1">
                            <Link
                              href={`/app/invoices/${i.reference}`}
                              aria-label={`Open invoice ${i.reference}`}
                              title="Open"
                              className="press inline-flex size-11 items-center justify-center rounded-xl text-muted hover:bg-border hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                            >
                              <ExternalLink className="size-5" aria-hidden />
                            </Link>
                            {i.payment_reference && (
                              <Link
                                href={`/receipt/${i.payment_reference}`}
                                aria-label={`Receipt for invoice ${i.reference}`}
                                title="Receipt"
                                className="press inline-flex size-11 items-center justify-center rounded-xl text-muted hover:bg-border hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                              >
                                <FileText className="size-5" aria-hidden />
                              </Link>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <ul className="space-y-2 md:hidden">
                {shown.map((i) => (
                  <li key={i.reference} className="relative rounded-2xl border border-border bg-surface p-4">
                    <Link href={`/app/invoices/${i.reference}`} className="block focus-visible:outline-2 focus-visible:outline-accent">
                      <span className="flex items-start justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{i.description}</span>
                          <span className="mt-0.5 block text-xs text-muted">{formatDate(i.created_at)}</span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block font-semibold tabular-nums">{formatMinor(i.amount_minor, i.currency_code)}</span>
                          <span className="mt-1 inline-block">
                            <Pill status={i.status} />
                          </span>
                        </span>
                      </span>
                    </Link>
                    {i.payment_reference && (
                      <Link href={`/receipt/${i.payment_reference}`} className="mt-1 inline-flex min-h-11 items-center text-xs text-muted underline">
                        Receipt
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}
