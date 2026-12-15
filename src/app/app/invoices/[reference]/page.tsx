import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { CopyLink } from "@/features/account/copy-link";
import { CancelInvoiceButton } from "@/features/invoices/cancel-button";
import { PublishInvoiceButton } from "@/features/invoices/publish-button";
import { formatMinor } from "@/lib/invoices/currency";
import { INVOICE_STATUS_LABEL } from "@/lib/invoices/types";
import { usdc } from "@/lib/format/usdc";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { invoiceStore } from "@/server/invoices";
import { requireMerchant } from "@/server/services/page-auth";
import { PageContainer } from "@/components/page-container";
import { appUrl, qrDataUrl } from "@/server/qr";

export const metadata: Metadata = { title: "Invoice" };
export const dynamic = "force-dynamic";

export default async function InvoiceDetail({ params }: { params: Promise<{ reference: string }> }) {
  const { user } = await requireMerchant();
  const ref = invoiceReferenceSchema.safeParse((await params).reference);
  if (!ref.success) notFound();
  const store = invoiceStore();
  const inv = await store.getInvoice(ref.data);
  if (!inv || inv.merchant_user_id !== user.id) notFound();
  const link = appUrl(`/i/${inv.reference}`);
  const qr = inv.status === "open" ? await qrDataUrl(link) : null;
  const sales = await store.sales(user.id, 200);
  const row = sales.invoices.find((i) => i.reference === inv.reference);
  return (
    <PageContainer className="space-y-6">
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">{inv.description}</h1>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">Amount</dt>
          <dd className="tabular-nums">{formatMinor(inv.amount_minor, inv.currency_code)}</dd>
          <dt className="text-muted">You receive at least</dt>
          <dd className="tabular-nums">{usdc(inv.minimum_settlement_usdc_base_units)}</dd>
          <dt className="text-muted">Target</dt>
          <dd className="tabular-nums">{usdc(inv.settlement_target_usdc_base_units)}</dd>
          <dt className="text-muted">Status</dt>
          <dd>{INVOICE_STATUS_LABEL[inv.status]}</dd>
          <dt className="text-muted">Expires</dt>
          <dd>{inv.status === "draft" ? "When published, after the chosen window" : new Date(inv.expires_at).toUTCString()}</dd>
          {row?.received_usdc_base_units && (
            <>
              <dt className="text-muted">Received</dt>
              <dd className="tabular-nums">{usdc(row.received_usdc_base_units)}</dd>
            </>
          )}
          {row?.excess_usdc_base_units && row.excess_usdc_base_units !== "0" && (
            <>
              <dt className="text-muted">Above the target</dt>
              <dd className="tabular-nums">{usdc(row.excess_usdc_base_units)}</dd>
            </>
          )}
        </dl>
        {inv.status === "underpaid" && (
          <p className="text-sm text-muted">The payment was received, but the invoice remains unpaid. You can create a new invoice for the remainder. A refund is a separate payment.</p>
        )}
        {row?.payment_reference && (
          <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={`/receipt/${row.payment_reference}`}>
            View receipt
          </Link>
        )}
        {qr && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr} alt="QR code that opens this invoice" width={240} height={240} className="rounded-lg bg-white" />
            <CopyLink value={link} />
          </>
        )}
        {inv.status === "draft" && (
          <>
            <p className="text-sm text-muted">This draft is private. Customers cannot see or pay it until you publish it. Amounts are recalculated when you publish.</p>
            <PublishInvoiceButton reference={inv.reference} />
          </>
        )}
        {(inv.status === "open" || inv.status === "draft") && <CancelInvoiceButton reference={inv.reference} />}
      </Card>
    </PageContainer>
  );
}
