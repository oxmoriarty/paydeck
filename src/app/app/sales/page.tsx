import type { Metadata } from "next";
import Link from "next/link";
import { Card, PageShell } from "@/components/ui";
import { formatMinor } from "@/lib/invoices/currency";
import { INVOICE_STATUS_LABEL } from "@/lib/invoices/types";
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
  const value = (units: string | null) => (units ? usdcToPreferred(units, currency, rates, now) : null);
  const receivedValue = value(s.received_usdc_base_units);
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Sales</h1>
        <p className="text-sm text-muted">Totals count only payments that Paydeck verified on Solana.</p>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">Received</dt>
          <dd className="tabular-nums">
            {usdc(s.received_usdc_base_units)}
            {receivedValue && <span className="block text-muted">About {receivedValue} (estimate)</span>}
          </dd>
          <dt className="text-muted">Confirmed payments</dt>
          <dd className="tabular-nums">{s.confirmed_payments}</dd>
          {!!s.sent_as_is_payments && (
            <>
              <dt className="text-muted">Received as other tokens</dt>
              <dd className="tabular-nums">{s.sent_as_is_payments} (not in the USDC total)</dd>
            </>
          )}
          <dt className="text-muted">Paid invoices</dt>
          <dd className="tabular-nums">{s.paid_invoices}</dd>
          <dt className="text-muted">Underpaid invoices</dt>
          <dd className="tabular-nums">{s.underpaid_invoices}</dd>
          <dt className="text-muted">Awaiting Payment</dt>
          <dd className="tabular-nums">{s.open_invoices}</dd>
          <dt className="text-muted">Drafts</dt>
          <dd className="tabular-nums">{s.draft_invoices}</dd>
          <dt className="text-muted">Expired or cancelled</dt>
          <dd className="tabular-nums">{s.expired_invoices + s.cancelled_invoices}</dd>
          <dt className="text-muted">Needs review</dt>
          <dd className="tabular-nums">{s.needs_review}</dd>
        </dl>
      </Card>
      <Card className="space-y-3">
        <h2 className="text-lg font-semibold">Recent invoices</h2>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted">No sales yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {invoices.map((i) => (
              <li key={i.reference} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  {i.description}
                  <span className="ml-2 tabular-nums">{formatMinor(i.amount_minor, i.currency_code)}</span>
                  {i.received_usdc_base_units && <span className="block text-muted">Received {usdc(i.received_usdc_base_units)}
                      {value(i.received_usdc_base_units) && ` (about ${value(i.received_usdc_base_units)}, estimate)`}
                    </span>}
                </span>
                <span className="flex items-center gap-3">
                  <span className="text-muted">{INVOICE_STATUS_LABEL[i.status]}</span>
                  {i.payment_reference && (
                    <Link className="min-h-11 content-center underline" href={`/receipt/${i.payment_reference}`}>
                      Receipt
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageShell>
  );
}
