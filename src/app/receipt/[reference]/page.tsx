import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, Notice, PageShell } from "@/components/ui";
import { formatMinor } from "@/lib/invoices/currency";
import { usdc } from "@/lib/format/usdc";
import { signupUrlFor } from "@/lib/auth/return-to";
import { WRAPPED_SOL_MINT } from "@/lib/solana/ata";
import { canView } from "@/lib/payments/access";
import { referenceSchema } from "@/lib/payments/schemas";
import { RefundPanel } from "@/features/refunds/refund-panel";
import { refundFailureText, REFUND_STATUS_LABEL } from "@/lib/refunds/types";
import { fromBaseUnitsString } from "@/lib/payments/amount";
import { invoiceStore } from "@/server/invoices";
import { marketService } from "@/server/market";
import { usdcMint } from "@/server/payments";
import { refundStore } from "@/server/refunds";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Receipt", robots: { index: false } };
export const dynamic = "force-dynamic";

/** The received token amount with its symbol, from CoinGecko token details. Falls back to plain wording when they are unavailable. */
async function tokenAmountText(mint: string, units: string | null): Promise<string> {
  if (!units) return "the token amount sent";
  try {
    const snap = await marketService().snapshot(mint, 24 * 60 * 60 * 1000);
    const decimals = mint === WRAPPED_SOL_MINT ? 9 : snap?.decimals ?? null;
    if (decimals !== null) return `${fromBaseUnitsString(units, decimals, decimals)} ${snap?.symbol ?? "tokens"}`;
  } catch {
    // Fall through to the plain wording.
  }
  return "the exact token amount sent";
}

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
  // A Send as is payment delivered the exact token, so the received amount is in that token, not USDC, and it has no refund.
  const sentAsIs = p.output_mint !== usdcMint();
  const receivedText = confirmed && sentAsIs ? await tokenAmountText(p.output_mint, p.output_usdc_value) : usdc(p.output_usdc_value);
  const refundSummary = confirmed && !sentAsIs ? await refundStore().forPayment(p.reference).catch(() => null) : null;
  const isRecipient = user !== null && p.recipient_user_id === user.id;
  const refundable = refundSummary?.refundable_usdc_base_units ?? "0";
  const isParticipant = user !== null && (p.payer_user_id === user.id || p.recipient_user_id === user.id);
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Receipt</h1>
        <Notice tone={confirmed ? "success" : "info"}>
          {confirmed ? `Payment confirmed. Received ${receivedText}.` : "This payment is not confirmed yet. Amounts appear after Solana finalizes the transaction."}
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
        {refundSummary && refundSummary.refunds.length > 0 && (
          <section className="space-y-2" aria-label="Refunds">
            <h2 className="text-lg font-semibold">Refunds</h2>
            <p className="text-sm text-muted">A refund is a separate payment. Refunded so far: {usdc(refundSummary.refunded_usdc_base_units)}.</p>
            <ul className="divide-y divide-border text-sm">
              {refundSummary.refunds.map((x) => (
                <li key={x.reference} className="space-y-1 py-2">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="tabular-nums">{usdc(x.amount_usdc_base_units)}</span>
                    <span className="text-muted">{REFUND_STATUS_LABEL[x.status]}</span>
                  </div>
                  {refundFailureText(x.failure_code) && x.status !== "confirmed" && <p className="text-muted">{refundFailureText(x.failure_code)}</p>}
                  {x.transaction_signature && x.status === "confirmed" && <p className="break-all text-xs text-muted">Transaction {x.transaction_signature}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {isRecipient && confirmed && BigInt(refundable) > 0n && (
          <section className="space-y-3 border-t border-border pt-4" aria-label="Refund this payment">
            <h2 className="text-lg font-semibold">Refund this payment</h2>
            <RefundPanel paymentReference={p.reference} refundableUsdcBaseUnits={refundable} payerWallet={p.payer_wallet_address} />
          </section>
        )}
        {p.transaction_signature && <p className="break-all text-xs text-muted">Transaction {p.transaction_signature}</p>}
        {!user && p.payer_user_id === null && (
          <p className="text-sm text-muted">
            This receipt is available to anyone with this link, so keep it private. Want an account for later?{" "}
            <Link href={signupUrlFor(`/receipt/${p.reference}`)} className="underline">
              Create a Paydeck account
            </Link>
            . It is optional and your wallet is only linked if you verify it yourself.
          </p>
        )}
        {user && (
          <Link href="/app" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
            Back to home
          </Link>
        )}
      </Card>
    </PageShell>
  );
}
