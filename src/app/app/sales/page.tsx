import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SalesList } from "@/features/sales/sales-list";
import { summaryCards } from "@/features/sales/sales-view";
import { RefreshButton } from "@/features/sales/refresh-button";
import { usdc } from "@/lib/format/usdc";
import { usdcToPreferred } from "@/lib/account/currency-display";
import { nowMs } from "@/lib/format/now";
import { preferredCurrency } from "@/server/account";
import { usdRatesOrNull } from "@/server/market/rates";
import { invoiceStore } from "@/server/invoices";
import { requireMerchant } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Sales" };
export const dynamic = "force-dynamic";

export default async function SalesPage() {
  const { user } = await requireMerchant();
  const [{ summary: s, invoices }, currency, rates] = await Promise.all([invoiceStore().sales(user.id, 100), preferredCurrency(user.id), usdRatesOrNull()]);
  const now = nowMs();
  const estimate = s.received_usdc_base_units ? usdcToPreferred(s.received_usdc_base_units, currency, rates, now) : null;
  const cards = summaryCards(s, usdc(s.received_usdc_base_units)).map((c) =>
    c.id === "received"
      ? {
          ...c,
          note: [estimate ? `About ${estimate}` : null, s.sent_as_is_payments ? `+${s.sent_as_is_payments} paid in other tokens` : null].filter(Boolean).join(". ") || undefined,
        }
      : c,
  );
  return (
    <main className="mx-auto w-full max-w-6xl space-y-4 px-4 py-4 pb-8 md:space-y-5 md:px-8 md:py-8">
      <div className="flex items-center md:hidden">
        <Link
          href="/app"
          aria-label="Back to Home"
          className="-ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <h1 className="flex-1 text-center text-base font-semibold">Sales</h1>
        <RefreshButton />
      </div>
      <SalesList invoices={invoices} nowMs={now} cards={cards} />
    </main>
  );
}
