import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, Notice, PageShell } from "@/components/ui";
import { formatMinor } from "@/lib/invoices/currency";
import { usdc } from "@/lib/format/usdc";
import { canView } from "@/lib/payments/access";
import { referenceSchema } from "@/lib/payments/schemas";
import { invoiceStore } from "@/server/invoices";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Receipt", robots: { index: false } };
export const dynamic = "force-dynamic";

const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

/** Receipt for a participant, or for a guest payment through its unguessable reference. Only verified amounts are shown as received. */
export default async function ReceiptPage({ params }: { params: Promise<{ reference: string }> }) {
  const ref = referenceSchema.safeParse((await params).reference);
  if (!ref.success) notFound();
  const user = await currentUser();
  const r = await invoiceStore().receipt(ref.data);
  if (!r || !canView(r.payment, user?.id ?? null)) notFound();
  const p = r.payment;
  const confirmed = p.payment_status === "confirmed" && p.verification_status === "verified";
  const isParticipant = user !== null && (p.payer_user_id === user.id || p.recipient_user_id === user.id);
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Receipt</h1>
        <Notice tone={confirmed ? "success" : "info"}>
          {confirmed ? `Payment confirmed. Received ${usdc(p.output_usdc_value)}.` : "This payment is not confirmed yet. Amounts appear after Solana finalizes the transaction."}
        </Notice>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">To</dt>
          <dd>{r.recipient_business_name ?? (r.recipient_username ? `@${r.recipient_username}` : short(p.recipient_wallet_address))}</dd>
          {isParticipant && (
            <>
              <dt className="text-muted">From</dt>
              <dd>{r.payer_username ? `@${r.payer_username}` : `Guest wallet ${short(p.payer_wallet_address)}`}</dd>
            </>
          )}
          {r.invoice && (
            <>
              <dt className="text-muted">Invoice</dt>
              <dd>{r.invoice.description}</dd>
              <dt className="text-muted">Invoice amount</dt>
              <dd className="tabular-nums">{formatMinor(r.invoice.amount_minor, r.invoice.currency_code)}</dd>
              <dt className="text-muted">Invoice status</dt>
              <dd className="capitalize">{r.invoice.status}</dd>
              {r.invoice.excess_usdc_base_units && r.invoice.excess_usdc_base_units !== "0" && (
                <>
                  <dt className="text-muted">Above the amount owed</dt>
                  <dd className="tabular-nums">{usdc(r.invoice.excess_usdc_base_units)}</dd>
                </>
              )}
            </>
          )}
          {r.payment_request?.description && (
            <>
              <dt className="text-muted">Note</dt>
              <dd>{r.payment_request.description}</dd>
            </>
          )}
          <dt className="text-muted">Status</dt>
          <dd className="capitalize">{p.payment_status.replace("_", " ")}</dd>
          {p.finalized_at && (
            <>
              <dt className="text-muted">Finalized</dt>
              <dd>{new Date(p.finalized_at).toUTCString()}</dd>
            </>
          )}
        </dl>
        {r.invoice?.status === "underpaid" && (
          <Notice tone="info">The payment was received, but the invoice remains unpaid. A refund is a separate payment.</Notice>
        )}
        {p.transaction_signature && <p className="break-all text-xs text-muted">Transaction {p.transaction_signature}</p>}
        {user && (
          <Link href="/app" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
            Back to home
          </Link>
        )}
      </Card>
    </PageShell>
  );
}
