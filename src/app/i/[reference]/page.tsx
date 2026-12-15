import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { nowMs } from "@/lib/format/now";
import { PageContainer } from "@/components/page-container";
import { Card, Notice, PageShell } from "@/components/ui";
import { AccountShell, completedAccount, SHELL_VIEWPORT, type CompletedAccount } from "@/features/shell/account-shell";
import { AccountInvoiceCheckout, InvoiceOptions } from "@/features/payments/invoice-checkout";
import { loginUrlFor } from "@/lib/auth/return-to";
import { toPublicInvoice } from "@/lib/invoices/types";
import { usdc } from "@/lib/format/usdc";
import { invoiceReferenceSchema } from "@/lib/payments/schemas";
import { invoiceAmountView } from "@/lib/account/currency-display";
import { preferredCurrency, verifiedWalletName } from "@/server/account";
import { usdRatesOrNull } from "@/server/market/rates";
import { invoiceStore } from "@/server/invoices";
import { usdcLogoUrl } from "@/server/market";
import { usdcMint, walletForUser } from "@/server/payments";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Invoice", robots: { index: false } };
export const viewport = SHELL_VIEWPORT;
export const dynamic = "force-dynamic";

/**
 * A signed in account with a finished onboarding sees the page inside the app shell (sidebar, top bar, bottom tabs), with
 * the back arrow header on phones. Guests and unfinished accounts keep the standalone page.
 */
function Frame({ account, children }: { account: CompletedAccount | null; children: ReactNode }) {
  if (!account) return <PageShell>{children}</PageShell>;
  return (
    <AccountShell account={account}>
      <PageContainer className="space-y-4">
        <div className="flex items-center md:hidden">
          <div className="w-11">
            <Link href="/app" aria-label="Back to Home" className="press -ml-2 inline-flex size-11 items-center justify-center rounded-full hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <ArrowLeft className="size-5" aria-hidden />
            </Link>
          </div>
          <p className="flex-1 text-center text-base font-semibold">Pay invoice</p>
          <div className="w-11" />
        </div>
        {children}
      </PageContainer>
    </AccountShell>
  );
}

/**
 * One safe state for every invoice link that cannot be paid: unknown, malformed, draft, expired,
 * cancelled, paid, underpaid or processing. The page does not reveal which, so references cannot be
 * enumerated and a paid invoice does not leak its history to whoever holds the link.
 */
function Unavailable({ account }: { account: CompletedAccount | null }) {
  return (
    <Frame account={account}>
      <Card className="space-y-3">
        <h1 className="text-2xl font-semibold">Invoice not available</h1>
        <Notice tone="info">This invoice cannot be paid. It may have expired, been cancelled or already been paid, or the link may be wrong. Ask the merchant for a new link.</Notice>
      </Card>
    </Frame>
  );
}

/**
 * Merchant invoice page. Signed out visitors choose Pay as guest (USDC only, direct transfer, no account)
 * or Login / Sign up, which returns here. Signed in payers get the full multi token checkout. The merchant wallet
 * never reaches this page. It is shown to a guest only on the order screen, just before they sign.
 */
export default async function InvoicePage({ params }: { params: Promise<{ reference: string }> }) {
  const user = await currentUser();
  const account = await completedAccount(user);
  const ref = invoiceReferenceSchema.safeParse((await params).reference);
  if (!ref.success) return <Unavailable account={account} />;
  const row = await invoiceStore().getInvoice(ref.data);
  if (!row || row.status === "draft") return <Unavailable account={account} />;
  const inv = toPublicInvoice(row, nowMs());
  if (!inv.payable) return <Unavailable account={account} />;
  // Authoritative data is read on every request. Nothing from before a login is reused.
  const usdcImageUrl = await usdcLogoUrl(usdcMint());
  // Only a signed in payer has a preference. A guest sees the invoice currency and the USDC to pay.
  const preferred = user ? await preferredCurrency(user.id) : null;
  const view = invoiceAmountView(inv, preferred, preferred && preferred !== inv.currency ? await usdRatesOrNull() : null, nowMs());
  return (
    <Frame account={account}>
      <Card>
        <div className="mx-auto w-full max-w-xl space-y-4">
        <p className="text-sm text-muted">Invoice from</p>
        <h1 className="text-2xl font-semibold">{inv.merchantName}</h1>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">For</dt>
          <dd>{inv.description}</dd>
          <dt className="text-muted">Amount</dt>
          <dd className="tabular-nums">{view.billed}</dd>
          {view.estimate && (
            <>
              <dt className="text-muted">{view.estimate.label}</dt>
              <dd className="tabular-nums text-muted">About {view.estimate.text}</dd>
            </>
          )}
          <dt className="text-muted">{user ? "Amount due" : "USDC to pay"}</dt>
          <dd className="tabular-nums">{usdc(inv.settlementTargetUsdcBaseUnits)}</dd>
          <dt className="text-muted">Minimum accepted</dt>
          <dd className="tabular-nums">{usdc(inv.minimumAcceptableUsdcBaseUnits)}</dd>
          <dt className="text-muted">Status</dt>
          <dd>{inv.statusLabel}</dd>
          <dt className="text-muted">Expires</dt>
          <dd>{new Date(inv.expiresAt).toUTCString()}</dd>
        </dl>
        {user ? (
          <>
            <p className="text-sm text-muted">{inv.instructions}</p>
            <AccountInvoiceCheckout
              reference={inv.reference}
              owedUsdcBaseUnits={inv.settlementTargetUsdcBaseUnits}
              minimumUsdcBaseUnits={inv.minimumAcceptableUsdcBaseUnits}
              usdcMint={usdcMint()}
              usdcImageUrl={usdcImageUrl}
              accountId={user.id}
              linkedWalletName={await verifiedWalletName(user.id)}
              verifiedWallet={(await walletForUser(user.id))?.wallet}
            />
          </>
        ) : (
          <InvoiceOptions
            reference={inv.reference}
            usdcMint={usdcMint()}
            usdcImageUrl={usdcImageUrl}
            owedUsdcBaseUnits={inv.settlementTargetUsdcBaseUnits}
            loginHref={loginUrlFor(`/i/${inv.reference}`, "")}
          />
        )}
        </div>
      </Card>
    </Frame>
  );
}
