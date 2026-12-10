import type { Metadata } from "next";
import { nowMs } from "@/lib/format/now";
import { Card, Notice, PageShell } from "@/components/ui";
import { PayForm } from "@/features/payments/pay-form";
import { RequestCheckout } from "@/features/payments/request-checkout";
import { requestRequirement } from "@/lib/invoices/service";
import { toRequestView } from "@/lib/invoices/types";
import { requestReferenceSchema } from "@/lib/payments/schemas";
import { usdc } from "@/lib/format/usdc";
import { normalizeUsername, USERNAME_PATTERN } from "@/lib/validation/username";
import { invoiceDeps, invoiceStore } from "@/server/invoices";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Pay" };
export const dynamic = "force-dynamic";

export default async function PayPage({ searchParams }: { searchParams: Promise<{ to?: string; request?: string }> }) {
  const { state } = await requireAccount();
  const q = await searchParams;

  if (q.request) {
    const ref = requestReferenceSchema.safeParse(q.request);
    const req = ref.success ? await invoiceStore().getRequest(ref.data) : null;
    const allowed = req && (!req.payer_username || normalizeUsername(req.payer_username) === normalizeUsername(state.username));
    if (!req || !allowed) {
      return (
        <PageShell>
          <Card className="space-y-3">
            <h1 className="text-2xl font-semibold">Payment request</h1>
            <Notice tone="error">This request was not found.</Notice>
          </Card>
        </PageShell>
      );
    }
    const view = toRequestView(req, nowMs());
    let owed: string | undefined;
    if (view.status === "pending") {
      try {
        owed = (await requestRequirement(invoiceDeps(), req)).targetUsdcBaseUnits.toString();
      } catch {
        owed = undefined;
      }
    }
    return (
      <PageShell>
        <Card className="space-y-4">
          <h1 className="text-2xl font-semibold">Payment request from @{view.requester}</h1>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted">Amount</dt>
            <dd className="tabular-nums">{`${view.amount} ${view.currency}`}</dd>
            {view.tokenMint && (
              <>
                <dt className="text-muted">Token</dt>
                <dd className="break-all font-mono text-xs">{view.tokenMint}</dd>
              </>
            )}
            {view.description && (
              <>
                <dt className="text-muted">Note</dt>
                <dd>{view.description}</dd>
              </>
            )}
            <dt className="text-muted">Expires</dt>
            <dd>{new Date(view.expiresAt).toUTCString()}</dd>
            <dt className="text-muted">Status</dt>
            <dd className="capitalize">{view.status}</dd>
          </dl>
          {owed && <p className="text-sm text-muted">The requester receives at least {usdc(owed)}.{view.tokenMint ? " This is recalculated from the current market price when you start the payment." : ""}</p>}
          {view.status === "pending" && !owed && view.tokenMint && <Notice tone="error">The price for this token is not available right now. Try again shortly.</Notice>}
          {view.status === "pending" ? (
            <RequestCheckout reference={view.reference} owedUsdcBaseUnits={owed} summary="You choose the token. The requester receives USDC." />
          ) : (
            <Notice tone="info">{view.status === "paid" ? "This request is paid." : "This request can no longer be paid."}</Notice>
          )}
        </Card>
      </PageShell>
    );
  }

  const to = q.to && USERNAME_PATTERN.test(normalizeUsername(q.to)) ? normalizeUsername(q.to) : "";
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Pay by username</h1>
        <PayForm initialUsername={to} />
      </Card>
    </PageShell>
  );
}
