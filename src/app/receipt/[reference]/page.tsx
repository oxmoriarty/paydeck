import { DataAttribution } from "@/components/data-attribution";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { RefundPanel } from "@/features/refunds/refund-panel";
import { BackButton, LocalTime, RefundDialog } from "@/features/receipt/receipt-client";
import { DetailRows, Hero, Section } from "@/features/receipt/receipt-parts";
import { usdcToPreferred } from "@/lib/account/currency-display";
import { nowMs } from "@/lib/format/now";
import { usdc } from "@/lib/format/usdc";
import { signupUrlFor } from "@/lib/auth/return-to";
import { isRecipientOf, viewableReceipt } from "@/lib/receipt/access";
import { buildReceipt, solscanTxUrl, truncateMiddle } from "@/lib/receipt/model";
import { canOfferRefund } from "@/lib/refunds/eligibility";
import { refundFailureText, REFUND_STATUS_LABEL } from "@/lib/refunds/types";
import { preferredCurrency } from "@/server/account";
import { invoiceStore } from "@/server/invoices";
import { usdRatesOrNull } from "@/server/market/rates";
import { usdcMint } from "@/server/payments";
import { resolveReceiptTokens } from "@/server/receipt/tokens";
import { refundStore } from "@/server/refunds";
import { PageContainer } from "@/components/page-container";
import { AccountShell, completedAccount, SHELL_VIEWPORT } from "@/features/shell/account-shell";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Transaction details", robots: { index: false } };
export const viewport = SHELL_VIEWPORT;
export const dynamic = "force-dynamic";

const BUTTON = "press inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors";

/** Transaction details for a participant, or for a guest payment through its unguessable reference. Only verified amounts are shown as received. */
export default async function ReceiptPage({ params }: { params: Promise<{ reference: string }> }) {
  const reference = (await params).reference;
  const user = await currentUser();
  // A signed in account with a finished onboarding gets the app shell. Guests keep the standalone page.
  const account = await completedAccount(user);
  const view = await viewableReceipt(reference, user?.id ?? null, (ref) => invoiceStore().receipt(ref));
  if (!view) notFound();
  const mint = usdcMint();
  const tokens = await resolveReceiptTokens(view, mint, false);
  const model = buildReceipt({ view, usdcMint: mint, outputToken: tokens.output, inputToken: tokens.input });
  const p = view.payment;
  const sentAsIs = model.kind === "sent_as_is";
  const refundSummary = model.confirmed && !sentAsIs ? await refundStore().forPayment(p.reference).catch(() => null) : null;
  const refundable = refundSummary?.refundable_usdc_base_units ?? "0";
  // Refunds are for merchant invoice payments only. Personal accounts and Normal Pay payments never get a Refund button.
  const isRecipient = isRecipientOf(view, user?.id ?? null);
  const onboarding = user && isRecipient ? await onboardingState(user) : null;
  const accountType = onboarding && onboarding.stage === "complete" ? onboarding.accountType : null;
  const canRefund = canOfferRefund({ isRecipient, accountType, hasInvoice: view.invoice !== null, confirmed: model.confirmed, verified: p.verification_status === "verified", refundableBaseUnits: refundable });
  // An estimate in the viewer's preferred currency, on this page only and only for a plain USDC payment.
  let about: string | null = null;
  if (user && model.confirmed && !sentAsIs && !view.invoice && p.output_usdc_value) {
    const [currency, rates] = await Promise.all([preferredCurrency(user.id), usdRatesOrNull()]);
    const value = usdcToPreferred(p.output_usdc_value, currency, rates, nowMs());
    if (value) about = `About ${value}`;
  }
  const refunds = refundSummary?.refunds ?? [];
  const page = (
    <PageContainer className="space-y-4">
      <div className={`flex items-center ${account ? "md:hidden" : ""}`}>
        <div className="w-11">
          {user ? (
            <Link href="/app/activity" aria-label="Back to Activity" className="press -ml-2 inline-flex size-11 items-center justify-center rounded-full hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <ArrowLeft className="size-5" aria-hidden />
            </Link>
          ) : (
            <BackButton />
          )}
        </div>
        <h1 className="flex-1 text-center text-base font-semibold">Transaction details</h1>
        <div className="w-11" />
      </div>
      <Hero model={model} about={about} />
      <DetailRows model={model} />
      {about && <DataAttribution />}
      {model.notice && (
        <p role="status" className="rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-muted">
          {model.notice}
        </p>
      )}
      {refunds.length > 0 && refundSummary && (
        <Section title="Refunds">
          <div className="divide-y divide-border rounded-2xl border border-border bg-surface px-4">
            {refunds.map((x) => (
              <div key={x.reference} className="space-y-0.5 py-2.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-semibold tabular-nums">{usdc(x.amount_usdc_base_units)}</span>
                  <span className="text-muted">{REFUND_STATUS_LABEL[x.status]}</span>
                </div>
                <div className="flex items-center justify-between gap-3 text-xs text-muted">
                  <LocalTime iso={x.confirmed_at ?? x.created_at} />
                  {x.transaction_signature && x.status === "confirmed" && (
                    <a href={solscanTxUrl(x.transaction_signature)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                      {truncateMiddle(x.transaction_signature, 4, 4)}
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                  )}
                </div>
                {refundFailureText(x.failure_code) && x.status !== "confirmed" && <p className="text-xs text-muted">{refundFailureText(x.failure_code)}</p>}
              </div>
            ))}
            <div className="flex justify-between py-2.5 text-sm">
              <span className="text-muted">Refunded so far</span>
              <span className="font-semibold tabular-nums">{usdc(refundSummary.refunded_usdc_base_units)}</span>
            </div>
          </div>
        </Section>
      )}
      {!user && p.payer_user_id === null && (
        <p className="text-center text-xs text-muted">
          Anyone with this link can view this receipt.{" "}
          <Link href={signupUrlFor(`/receipt/${p.reference}`)} className="underline">
            Create a Paydeck account
          </Link>
        </p>
      )}
      <div className="flex gap-3 pt-2">
        <Link href={`/receipt/${p.reference}/view`} className={`${BUTTON} bg-primary text-primary-text hover:bg-[#c8ff5c]`}>
          View receipt
        </Link>
        {canRefund ? (
          <RefundDialog>
            <RefundPanel paymentReference={p.reference} refundableUsdcBaseUnits={refundable} payerWallet={p.payer_wallet_address} />
          </RefundDialog>
        ) : (
          model.solscanUrl && (
            <a href={model.solscanUrl} target="_blank" rel="noopener noreferrer" className={`${BUTTON} border border-border bg-surface text-fg hover:bg-[#222226]`}>
              View on Solscan
            </a>
          )
        )}
      </div>
    </PageContainer>
  );
  return account ? <AccountShell account={account}>{page}</AccountShell> : page;
}
