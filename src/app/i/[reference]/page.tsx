import type { Metadata } from "next";
import { nowMs } from "@/lib/format/now";
import { notFound } from "next/navigation";
import { Card, Notice, PageShell } from "@/components/ui";
import { InvoiceCheckout } from "@/features/payments/invoice-checkout";
import { formatMinor } from "@/lib/invoices/currency";
import { toPublicInvoice } from "@/lib/invoices/types";
import { usdc } from "@/lib/format/usdc";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { invoiceStore } from "@/server/invoices";

export const metadata: Metadata = { title: "Invoice", robots: { index: false } };
export const dynamic = "force-dynamic";

const STATUS_COPY: Record<string, string> = {
  expired: "This invoice has expired. Ask the merchant for a new one.",
  cancelled: "This invoice was cancelled.",
  paid: "This invoice is paid.",
  underpaid: "This invoice received a payment below its minimum. The payment was received, but the invoice remains unpaid and cannot be paid again. Ask the merchant for a new invoice.",
  processing: "A payment for this invoice is being confirmed.",
};

/** Public guest checkout. Shows the safe projection only. The merchant wallet never reaches the browser. */
export default async function InvoicePage({ params }: { params: Promise<{ reference: string }> }) {
  const ref = invoiceReferenceSchema.safeParse((await params).reference);
  if (!ref.success) notFound();
  const row = await invoiceStore().getInvoice(ref.data);
  if (!row || row.status === "draft") notFound();
  const inv = toPublicInvoice(row, nowMs());
  return (
    <PageShell>
      <Card className="space-y-4">
        <p className="text-sm text-muted">Invoice from</p>
        <h1 className="text-2xl font-semibold">{inv.merchantName}</h1>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">For</dt>
          <dd>{inv.description}</dd>
          <dt className="text-muted">Amount</dt>
          <dd className="tabular-nums">{formatMinor(inv.amountMinor, inv.currency)}</dd>
          <dt className="text-muted">Amount due</dt>
          <dd className="tabular-nums">{usdc(inv.settlementTargetUsdcBaseUnits)}</dd>
          <dt className="text-muted">Minimum accepted</dt>
          <dd className="tabular-nums">{usdc(inv.minimumAcceptableUsdcBaseUnits)}</dd>
          <dt className="text-muted">Status</dt>
          <dd>{inv.statusLabel}</dd>
          <dt className="text-muted">Expires</dt>
          <dd>{new Date(inv.expiresAt).toUTCString()}</dd>
        </dl>
        {inv.payable ? (
          <>
            <p className="text-sm text-muted">{inv.instructions}</p>
            <InvoiceCheckout reference={inv.reference} owedUsdcBaseUnits={inv.settlementTargetUsdcBaseUnits} />
          </>
        ) : (
          <Notice tone={inv.status === "paid" ? "success" : "info"}>{STATUS_COPY[inv.status]}</Notice>
        )}
      </Card>
    </PageShell>
  );
}
