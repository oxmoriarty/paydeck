import type { Metadata } from "next";
import { ActivityList } from "@/features/activity/activity-list";
import { lookupActivityTokens } from "@/features/activity/lookup";
import { buildRow } from "@/features/activity/logic";
import { invoiceStore } from "@/server/invoices";
import { mintDecimals, tokenIdentities } from "@/server/market";
import { usdcMint } from "@/server/payments";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

/** The most recent payments shown. The data source takes a limit only, so there is no "Load more". */
const LIMIT = 100;

export default async function ActivityPage() {
  const { user } = await requireAccount();
  const items = await invoiceStore().activity(user.id, LIMIT);
  const mint = usdcMint();
  // One CoinGecko batch (logos, names, symbols) and one RPC call (decimals), only for what the rows need. A failure keeps the short mint.
  const { logos, details } = await lookupActivityTokens(items, mint, { identities: tokenIdentities, decimals: mintDecimals });
  return (
    <main className="mx-auto w-full max-w-6xl space-y-4 px-4 py-4 md:px-8 md:pb-8">
      <h1 className="sr-only">Activity</h1>
      <ActivityList rows={items.map((a) => buildRow(a, mint, logos, details))} />
    </main>
  );
}
