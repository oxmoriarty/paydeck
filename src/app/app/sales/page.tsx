import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SalesList } from "@/features/sales/sales-list";
import { summaryCards } from "@/features/sales/sales-view";
import { RefreshButton } from "@/features/sales/refresh-button";
import { receivedDisplay } from "@/lib/account/currency-display";
import { nowMs } from "@/lib/format/now";
import { preferredCurrency } from "@/server/account";
import { usdRatesOrNull } from "@/server/market/rates";
import { invoiceStore } from "@/server/invoices";
import { PageContainer } from "@/components/page-container";
import { requireMerchant } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Sales" };
export const dynamic = "force-dynamic";

export default async function SalesPage() {
  const { user } = await requireMerchant();
  const [{ summary: s, invoices }, currency, rates] = await Promise.all([invoiceStore().sales(user.id, 100), preferredCurrency(user.id), usdRatesOrNull()]);
  const now = nowMs();
  const received = receivedDisplay(s.received_usdc_base_units, currency, rates, now);
  const cards = summaryCards(s, received.value).map((c) =>
    c.id === "received"
      ? {
          ...c,
          sub: received.sub,
          note: s.sent_as_is_payments ? `+${s.sent_as_is_payments} paid in other tokens` : undefined,
        }
      : c,
  );
  return (
    <PageContainer className="space-y-4 md:space-y-5">
      <div className="flex items-center md:hidden">
        <Link
          href="/app"
          aria-label="Back to Home"
          className="press -ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <h1 className="flex-1 text-center text-base font-semibold">Sales</h1>
        <RefreshButton />
      </div>
      <SalesList invoices={invoices} nowMs={now} cards={cards} />
    </PageContainer>
  );
}
