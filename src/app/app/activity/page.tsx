import type { Metadata } from "next";
import Link from "next/link";
import { Card, PageShell } from "@/components/ui";
import { isUsdcOutput, receivedAmountText } from "@/lib/format/received-amount";
import { usdcToPreferred } from "@/lib/account/currency-display";
import { nowMs } from "@/lib/format/now";
import { preferredCurrency } from "@/server/account";
import { usdRatesOrNull } from "@/server/market/rates";
import { invoiceStore } from "@/server/invoices";
import { usdcMint } from "@/server/payments";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

export default async function ActivityPage() {
  const { user } = await requireAccount();
  const [items, currency, rates] = await Promise.all([invoiceStore().activity(user.id, 100), preferredCurrency(user.id), usdRatesOrNull()]);
  const now = nowMs();
  const mint = usdcMint();
  return (
    <PageShell>
      <Card className="space-y-3">
        <h1 className="text-2xl font-semibold">Activity</h1>
        {items.length === 0 ? (
          <p className="text-sm text-muted">No payments yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {items.map((a) => (
              <li key={a.reference} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  {a.direction === "sent" ? "Sent to" : "Received from"} {a.counterparty_username ? `@${a.counterparty_username}` : "a guest wallet"}
                  {a.received_usdc_base_units && (
                    <span className="ml-2 tabular-nums">
                      {receivedAmountText(a.received_usdc_base_units, a, mint)}
                      {isUsdcOutput(a, mint) && usdcToPreferred(a.received_usdc_base_units, currency, rates, now) && ` (about ${usdcToPreferred(a.received_usdc_base_units, currency, rates, now)}, estimate)`}
                    </span>
                  )}
                  <span className="block text-muted">{new Date(a.created_at).toUTCString()}</span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="capitalize text-muted">{a.payment_status.replace("_", " ")}</span>
                  <Link className="min-h-11 content-center underline" href={`/receipt/${a.reference}`}>
                    Receipt
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageShell>
  );
}
