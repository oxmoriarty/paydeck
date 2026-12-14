import { ArrowDownLeft, ArrowUpRight, ChevronRight, FileText, Store } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { UpgradeForm } from "@/features/account/upgrade-form";
import { HomeTop } from "@/features/home/home-top";
import { usdcToPreferred } from "@/lib/account/currency-display";
import { nowMs } from "@/lib/format/now";
import { isUsdcOutput, receivedAmountText, sumUsdcOutputs } from "@/lib/format/received-amount";
import { usdc } from "@/lib/format/usdc";
import { preferredCurrency } from "@/server/account";
import { embeddedWalletsConfig, walletKindFor } from "@/server/embedded";
import { invoiceStore } from "@/server/invoices";
import { usdcMint } from "@/server/payments";
import { usdRatesOrNull } from "@/server/market/rates";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

const RECENT = 4;
const SECTION = "rounded-2xl border border-border bg-surface p-5";

export default async function AppHome() {
  const { user, state } = await requireAccount();
  const [currency, activity, rates] = await Promise.all([preferredCurrency(user.id), invoiceStore().activity(user.id, 100), usdRatesOrNull()]);
  const mint = usdcMint();
  const now = nowMs();
  const received = sumUsdcOutputs(
    activity.filter((a) => a.direction === "received" && a.payment_status === "confirmed").map((a) => ({ ...a, amount: a.received_usdc_base_units })),
    mint,
  );
  // The Deposit action shows only for a Paydeck wallet while embedded wallets are enabled.
  const showDeposit = embeddedWalletsConfig().enabled && (await walletKindFor(user.id)) === "embedded";
  const receivedValue = usdcToPreferred(received, currency, rates, now);
  const merchant = state.accountType === "merchant";
  const recent = activity.slice(0, RECENT);

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 md:px-8 md:pb-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <h1 className="sr-only">Home</h1>
      <div className="space-y-4">
        <HomeTop
          currency={currency}
          username={state.username}
          address={state.walletAddress}
          merchant={merchant}
          deposit={showDeposit}
          receivedText={`Received ${usdc(received)}${receivedValue ? ` (about ${receivedValue}, estimate)` : ""}`}
        />
        {merchant && (
          <nav aria-label="Merchant" className="grid grid-cols-2 gap-3">
            {[
              ["/app/invoices", "Invoices", FileText],
              ["/app/sales", "Sales", Store],
            ].map(([href, label, Icon]) => {
              const I = Icon as typeof FileText;
              return (
                <Link key={href as string} href={href as string} className="flex min-h-11 items-center justify-between rounded-2xl border border-border bg-surface px-4 py-3 text-sm font-semibold">
                  <span className="flex items-center gap-2">
                    <I className="size-5 text-primary" aria-hidden strokeWidth={1.75} />
                    {label as string}
                  </span>
                  <ChevronRight className="size-4 text-muted" aria-hidden />
                </Link>
              );
            })}
          </nav>
        )}
      </div>

      <section aria-label="Recent activity" className={SECTION}>
        <Link href="/app/activity" className="inline-flex min-h-11 items-center gap-1 rounded-lg text-lg font-semibold">
          Recent activity
          <ChevronRight className="size-5 text-muted" aria-hidden />
        </Link>
        {recent.length === 0 ? (
          <p className="mt-1 text-sm text-muted">No payments yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {recent.map((a) => {
              const sent = a.direction === "sent";
              const Icon = sent ? ArrowUpRight : ArrowDownLeft;
              const who = a.counterparty_username ? `@${a.counterparty_username}` : "Guest wallet";
              return (
                <li key={a.reference}>
                  <Link href={`/receipt/${a.reference}`} className="flex min-h-14 items-center gap-3 py-2">
                    <span className={`flex size-10 shrink-0 items-center justify-center rounded-full ${sent ? "bg-white/10 text-fg" : "bg-primary/15 text-primary"}`} aria-hidden>
                      <Icon className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">
                        <span className="sr-only">{sent ? "Sent to " : "Received from "}</span>
                        {who}
                      </span>
                      <span className="block truncate text-xs capitalize text-muted">
                        {a.payment_status.replace("_", " ")} · {new Date(a.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
                      </span>
                    </span>
                    {a.received_usdc_base_units && (
                      <span className="shrink-0 text-right text-sm font-medium tabular-nums">
                        {receivedAmountText(a.received_usdc_base_units, a, mint)}
                        {isUsdcOutput(a, mint) && usdcToPreferred(a.received_usdc_base_units, currency, rates, now) && (
                          <span className="block text-xs font-normal text-muted">{usdcToPreferred(a.received_usdc_base_units, currency, rates, now)}</span>
                        )}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {!merchant && (
        <section aria-label="Accept invoices" className={`${SECTION} space-y-2 lg:col-span-2`}>
          <h2 className="text-base font-semibold">Accept invoices</h2>
          <p className="text-sm text-muted">Switch to a Merchant account. Same wallet and username.</p>
          <UpgradeForm />
        </section>
      )}
    </main>
  );
}
