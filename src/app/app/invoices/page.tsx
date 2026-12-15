import type { Metadata } from "next";
import Link from "next/link";
import { Card } from "@/components/ui";
import { InvoiceForm } from "@/features/invoices/invoice-form";
import { formatMinor } from "@/lib/invoices/currency";
import { INVOICE_STATUS_LABEL } from "@/lib/invoices/types";
import { preferredCurrency } from "@/server/account";
import { invoiceStore } from "@/server/invoices";
import { PageContainer } from "@/components/page-container";
import { requireMerchant } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Invoices" };
export const dynamic = "force-dynamic";

export default async function InvoicesPage() {
  const { user } = await requireMerchant();
  const sales = await invoiceStore().sales(user.id, 50);
  return (
    <PageContainer className="space-y-6">
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Create an invoice</h1>
        <p className="text-sm text-muted">Customers pay with any eligible token. You receive USDC directly in your wallet.</p>
        <InvoiceForm defaultCurrency={await preferredCurrency(user.id)} />
      </Card>
      <Card className="space-y-3">
        <h2 className="text-lg font-semibold">Your invoices</h2>
        {sales.invoices.length === 0 ? (
          <p className="text-sm text-muted">No invoices yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {sales.invoices.map((i) => (
              <li key={i.reference} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  {i.description}
                  <span className="ml-2 tabular-nums">{formatMinor(i.amount_minor, i.currency_code)}</span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="text-muted">{INVOICE_STATUS_LABEL[i.status]}</span>
                  <Link className="min-h-11 content-center underline" href={`/app/invoices/${i.reference}`}>
                    Open
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}
