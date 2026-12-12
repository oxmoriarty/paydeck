import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, PageShell } from "@/components/ui";
import { DecisionForm } from "@/features/admin/decision-form";
import { ReleaseForm } from "@/features/admin/release-form";
import { explorerClusterQuery, publicNetwork } from "@/lib/solana/network";
import { referenceSchema } from "@/lib/admin/review";
import { adminReviewStore, requireAdminPage } from "@/server/admin";

export const metadata: Metadata = { title: "Admin review detail", robots: { index: false } };
export const dynamic = "force-dynamic";


const explorer = (sig: string) => `https://explorer.solana.com/tx/${encodeURIComponent(sig)}${explorerClusterQuery(publicNetwork())}`;
const pretty = (v: unknown) => JSON.stringify(v, null, 2);

export default async function AdminReviewDetailPage({ params }: { params: Promise<{ reference: string }> }) {
  const admin = await requireAdminPage();
  const ref = referenceSchema.safeParse((await params).reference);
  if (!ref.success) notFound();
  const d = await adminReviewStore().detail(admin.id, ref.data);
  if (!d) notFound();
  const p = d.payment;
  const inReview = p.status === "requires_review";
  const releasable =
    p.payment_type === "invoice" && Boolean(p.signature) && (inReview || (p.status === "failed" && p.review_reason === "admin_verified_failed"));
  return (
    <PageShell>
      <Card className="space-y-3">
        <Link className="text-sm underline" href="/admin/review">
          Back to the queue
        </Link>
        <h1 className="text-xl font-semibold break-all">{p.reference}</h1>
        <p className="text-sm">
          Status {String(p.status)}, verification {String(p.verification_status)}, reason {String(p.review_reason ?? "none")}
        </p>
        {p.signature && (
          <a className="text-sm underline" href={explorer(p.signature)} target="_blank" rel="noopener noreferrer">
            Open in Solana Explorer
          </a>
        )}
        <h2 className="text-lg font-semibold">Payment and Jupiter details</h2>
        <pre className="overflow-x-auto text-xs">{pretty(p)}</pre>
        <h2 className="text-lg font-semibold">Reconciliation attempts</h2>
        <pre className="overflow-x-auto text-xs">{pretty(d.attempts)}</pre>
        <h2 className="text-lg font-semibold">Status events</h2>
        <pre className="overflow-x-auto text-xs">{pretty(d.events)}</pre>
        <h2 className="text-lg font-semibold">Decisions (audit log)</h2>
        <pre className="overflow-x-auto text-xs">{pretty(d.decisions)}</pre>
      </Card>
      {inReview && (
        <Card className="space-y-3">
          <h2 className="text-lg font-semibold">Record a decision</h2>
          <DecisionForm reference={String(p.reference)} />
        </Card>
      )}
      {releasable && (
        <Card className="space-y-3">
          <h2 className="text-lg font-semibold">Release held invoice</h2>
          <ReleaseForm reference={String(p.reference)} />
        </Card>
      )}
    </PageShell>
  );
}
