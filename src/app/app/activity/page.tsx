import type { Metadata } from "next";
import { ActivityList } from "@/features/activity/activity-list";
import { buildRow, mintsForLogos } from "@/features/activity/logic";
import { invoiceStore } from "@/server/invoices";
import { usdcLogoUrl } from "@/server/market";
import { usdcMint } from "@/server/payments";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

/** The most recent payments shown. The data source takes a limit only, so there is no "Load more". */
const LIMIT = 100;

/** Logo URLs by mint from the cached CoinGecko resolver. A failure leaves the letter fallback. */
async function logoMap(mints: string[]): Promise<Record<string, string | null>> {
  const found = await Promise.all(mints.map((m) => usdcLogoUrl(m).catch(() => null)));
  return Object.fromEntries(mints.map((m, i) => [m, found[i]]));
}

export default async function ActivityPage() {
  const { user } = await requireAccount();
  const items = await invoiceStore().activity(user.id, LIMIT);
  const mint = usdcMint();
  const logos = await logoMap(mintsForLogos(items, mint));
  return (
    <main className="mx-auto w-full max-w-6xl space-y-4 px-4 py-4 md:px-8 md:pb-8">
      <h1 className="sr-only">Activity</h1>
      <ActivityList rows={items.map((a) => buildRow(a, mint, logos))} />
    </main>
  );
}
