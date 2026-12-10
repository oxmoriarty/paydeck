import type { Metadata } from "next";
import Link from "next/link";
import { nowMs } from "@/lib/format/now";
import { Card, PageShell } from "@/components/ui";
import { RequestForm } from "@/features/requests/request-form";
import { toRequestView } from "@/lib/invoices/types";
import { invoiceStore } from "@/server/invoices";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

export default async function RequestsPage() {
  const { user } = await requireAccount();
  const rows = await invoiceStore().listRequests(user.id, 50);
  const now = nowMs();
  const views = rows.map((r) => ({ view: toRequestView(r, now), mine: r.requester_user_id === user.id }));
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Request a payment</h1>
        <RequestForm />
      </Card>
      <Card className="space-y-3">
        <h2 className="text-lg font-semibold">Your requests</h2>
        {views.length === 0 ? (
          <p className="text-sm text-muted">No requests yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {views.map(({ view, mine }) => (
              <li key={view.reference} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  {mine ? `To ${view.payerUsername ? `@${view.payerUsername}` : "anyone with the link"}` : `From @${view.requester}`}
                  <span className="ml-2 tabular-nums">{view.amount} {view.currency}</span>
                  {view.description && <span className="block text-muted">{view.description}</span>}
                </span>
                <span className="flex items-center gap-3">
                  <span className="capitalize text-muted">{view.status}</span>
                  {view.status === "pending" && (
                    <Link className="min-h-11 content-center underline" href={`/app/pay?request=${view.reference}`}>
                      {mine ? "Open" : "Pay"}
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageShell>
  );
}
