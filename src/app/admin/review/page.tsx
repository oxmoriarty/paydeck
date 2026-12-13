import type { Metadata } from "next";
import Link from "next/link";
import { Card, PageShell } from "@/components/ui";
import { RecoveryReview } from "@/features/admin/recovery-review";
import { ACTION_LABEL } from "@/lib/admin/review";
import { receivedAmountText } from "@/lib/format/received-amount";
import { usdc } from "@/lib/format/usdc";
import { adminReviewStore, requireAdminPage } from "@/server/admin";
import { usdcMint } from "@/server/payments";

export const metadata: Metadata = { title: "Admin review", robots: { index: false } };
export const dynamic = "force-dynamic";

const short = (a: string | null) => (a ? `${a.slice(0, 4)}...${a.slice(-4)}` : "none");

export default async function AdminReviewPage() {
  const admin = await requireAdminPage();
  const items = await adminReviewStore().queue(admin.id, 100);
  return (
    <PageShell>
      <Card className="space-y-3">
        <h1 className="text-2xl font-semibold">Payments in Requires Review</h1>
        <p className="text-sm text-muted">Internal tool. Every decision is written to an append-only audit log.</p>
        {items.length === 0 ? (
          <p className="text-sm text-muted">Nothing needs review.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {items.map((i) => (
              <li key={i.reference} className="space-y-1 py-3">
                <Link className="underline" href={`/admin/review/${i.reference}`}>
                  {i.reference}
                </Link>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                  <dt className="text-muted">Signature</dt>
                  <dd className="break-all">{i.signature ?? "none"}</dd>
                  <dt className="text-muted">Sender</dt>
                  <dd>{short(i.sender)}</dd>
                  <dt className="text-muted">Recipient</dt>
                  <dd>{short(i.recipient)}</dd>
                  <dt className="text-muted">Expected / detected</dt>
                  <dd className="tabular-nums">
                    {i.expected_usdc_base_units ? usdc(i.expected_usdc_base_units) : "n/a"} / {i.detected_usdc_base_units ? receivedAmountText(i.detected_usdc_base_units, { output_mint: i.settlement_mint, output_symbol: i.settlement_symbol, output_decimals: i.settlement_decimals }, usdcMint()) : "none"}
                  </dd>
                  <dt className="text-muted">Token to settlement</dt>
                  <dd>
                    {short(i.input_mint)} to {short(i.settlement_mint)}
                  </dd>
                  <dt className="text-muted">Type</dt>
                  <dd>{i.payment_type}</dd>
                  <dt className="text-muted">Verification</dt>
                  <dd>{i.verification_status}</dd>
                  <dt className="text-muted">Review reason</dt>
                  <dd>{i.review_reason ?? "none"}</dd>
                  <dt className="text-muted">Last attempt</dt>
                  <dd>{i.last_attempt_at ? `${i.last_attempt_at} (${i.last_attempt_outcome ?? "n/a"})` : "none"}</dd>
                  <dt className="text-muted">Latest decision</dt>
                  <dd>{i.latest_decision ? ACTION_LABEL[i.latest_decision] : "none"}</dd>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <RecoveryReview adminId={admin.id} />
      </Card>
    </PageShell>
  );
}
