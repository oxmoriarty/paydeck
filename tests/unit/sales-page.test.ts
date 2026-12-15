import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pageTitle } from "@/features/shell/nav";
import { DATE_RANGES, SALES_TABS, filterByRange, filterBySearch, filterByTab, statusPill, summaryCards, tabCounts } from "@/features/sales/sales-view";
import { INVOICE_STATUSES, INVOICE_STATUS_LABEL, type SalesView } from "@/lib/invoices/types";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const page = read("src/app/app/sales/page.tsx");
const list = read("src/features/sales/sales-list.tsx");
const refresh = read("src/features/sales/refresh-button.tsx");

const NOW = Date.parse("2026-06-30T00:00:00Z");
const inv = (reference: string, status: (typeof INVOICE_STATUSES)[number], created_at: string, description = "Design work") => ({ reference, status, created_at, description });
const summary = (over: Partial<SalesView["summary"]> = {}): SalesView["summary"] => ({
  received_usdc_base_units: "5000000",
  confirmed_payments: 2,
  needs_review: 0,
  paid_invoices: 2,
  underpaid_invoices: 0,
  open_invoices: 3,
  draft_invoices: 0,
  expired_invoices: 0,
  cancelled_invoices: 0,
  ...over,
});

describe("sales pure rules", () => {
  it("maps every status to a pill with its label", () => {
    for (const s of INVOICE_STATUSES) {
      const p = statusPill(s);
      expect(p.label).toBe(INVOICE_STATUS_LABEL[s]);
      expect(p.className).toBeTruthy();
      expect(p.dot).toBeTruthy();
    }
    expect(statusPill("paid").className).toContain("primary");
    expect(statusPill("open").className).toContain("accent");
    expect(statusPill("underpaid").className).toContain("amber");
  });

  it("has the requested tabs with the Awaiting Payment label", () => {
    expect(SALES_TABS.map((t) => t.label)).toEqual(["All", "Paid", "Awaiting Payment", "Underpaid", "Draft", "Expired", "Cancelled"]);
  });

  it("filters and counts by tab", () => {
    const items = [inv("a", "paid", "2026-06-29T00:00:00Z"), inv("b", "open", "2026-06-29T00:00:00Z"), inv("c", "paid", "2026-06-01T00:00:00Z")];
    expect(filterByTab(items, "all")).toHaveLength(3);
    expect(filterByTab(items, "paid").map((i) => i.reference)).toEqual(["a", "c"]);
    expect(tabCounts(items)).toMatchObject({ all: 3, paid: 2, open: 1, draft: 0 });
  });

  it("filters by date range", () => {
    const items = [inv("a", "paid", "2026-06-28T00:00:00Z"), inv("b", "paid", "2026-06-15T00:00:00Z"), inv("c", "paid", "2025-01-01T00:00:00Z")];
    expect(filterByRange(items, "7d", NOW).map((i) => i.reference)).toEqual(["a"]);
    expect(filterByRange(items, "30d", NOW).map((i) => i.reference)).toEqual(["a", "b"]);
    expect(filterByRange(items, "all", NOW)).toHaveLength(3);
    expect(DATE_RANGES.map((r) => r.label)).toEqual(["Last 7 days", "Last 30 days", "All time"]);
  });

  it("searches description and invoice number", () => {
    const items = [inv("INV-1", "paid", "2026-06-28T00:00:00Z", "Logo"), inv("INV-2", "paid", "2026-06-28T00:00:00Z", "Website")];
    expect(filterBySearch(items, "web").map((i) => i.reference)).toEqual(["INV-2"]);
    expect(filterBySearch(items, "inv-1")).toHaveLength(1);
    expect(filterBySearch(items, "  ")).toHaveLength(2);
  });

  it("shows the Needs review card only above zero", () => {
    expect(summaryCards(summary(), "5 USDC").map((c) => c.id)).toEqual(["received", "paid", "open"]);
    expect(summaryCards(summary({ needs_review: 2 }), "5 USDC").map((c) => c.id)).toEqual(["received", "paid", "open", "review"]);
  });
});

describe("Sales page source", () => {
  it("keeps the merchant guard and the data query", () => {
    expect(page).toContain("requireMerchant()");
    expect(page).toContain("invoiceStore().sales(user.id, 100)");
  });

  it("has a refresh button, a New invoice link and a mobile back arrow", () => {
    expect(refresh).toContain('aria-label="Refresh"');
    expect(refresh).toContain("router.refresh()");
    expect(list).toContain('href="/app/invoices"');
    expect(list).toContain("New invoice");
    expect(page).toContain('aria-label="Back to Home"');
    expect(page).toContain('href="/app"');
  });

  it("has the empty states and no features Paydeck lacks", () => {
    // stat cards fill the same width as the items card: equal fraction columns, no max width, no fixed column count
    const statGrid = list.match(/<ul className="([^"]*grid-cols-2[^"]*)"/)?.[1] ?? "";
    expect(statGrid).toContain("md:grid-flow-col");
    expect(statGrid).toContain("md:auto-cols-fr");
    expect(statGrid).toContain("w-full");
    expect(statGrid).not.toMatch(/max-w|md:grid-cols-[1-9]|\bw-\[|\bw-\d/);
    expect(list).toContain("No sales yet.");
    expect(list).toContain("No invoices match.");
    expect(list).toContain("Clear filters");
    const all = `${page}${list}`;
    expect(all).not.toMatch(/\bExport\b|\bstores?\b|\bVisa\b|\bCash\b|\bprint\b|[Aa]vatar/);
  });

  it("titles the desktop top bar Sales", () => {
    expect(pageTitle("/app/sales")).toBe("Sales");
  });
});
