import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, PageShell } from "@/components/ui";
import { UpgradeForm } from "@/features/account/upgrade-form";
import { LogoutButton } from "@/features/auth/logout-button";
import { QrScanner } from "@/features/scanner/qr-scanner";
import { usdcToPreferred } from "@/lib/account/currency-display";
import { nowMs } from "@/lib/format/now";
import { sumUsdcOutputs } from "@/lib/format/received-amount";
import { usdc } from "@/lib/format/usdc";
import { preferredCurrency } from "@/server/account";
import { embeddedWalletsConfig, walletKindFor } from "@/server/embedded";
import { invoiceStore } from "@/server/invoices";
import { usdcMint } from "@/server/payments";
import { usdRatesOrNull } from "@/server/market/rates";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

export default async function AppHome() {
  const user = await currentUser();
  if (!user) redirect("/login");
  const state = await onboardingState(user);
  if (state.stage !== "complete") redirect("/signup");
  const [currency, activity, rates] = await Promise.all([preferredCurrency(user.id), invoiceStore().activity(user.id, 100), usdRatesOrNull()]);
  const received = sumUsdcOutputs(
    activity.filter((a) => a.direction === "received" && a.payment_status === "confirmed").map((a) => ({ ...a, amount: a.received_usdc_base_units })),
    usdcMint(),
  );
  // The Deposit link shows only for a Paydeck (Privy) wallet while embedded wallets are enabled.
  const showDeposit = embeddedWalletsConfig().enabled && (await walletKindFor(user.id)) === "embedded";
  const receivedValue = usdcToPreferred(received, currency, rates, nowMs());
  const short = `${state.walletAddress.slice(0, 4)}...${state.walletAddress.slice(-4)}`;

  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">@{state.username}</h1>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <dt className="text-muted">Account type</dt>
          <dd className="capitalize">{state.accountType}</dd>
          <dt className="text-muted">Verified wallet</dt>
          <dd className="tabular-nums">{short}</dd>
          <dt className="text-muted">Preferred currency</dt>
          <dd>{currency}</dd>
          <dt className="text-muted">Received (last 100 payments)</dt>
          <dd className="tabular-nums">
            {usdc(received)}
            {receivedValue && <span className="block text-muted">About {receivedValue} (estimate)</span>}
          </dd>
        </dl>
        <nav aria-label="Account" className="grid gap-1 text-sm font-semibold text-primary">
          {[
            ["/app/pay", "Pay a username"],
            ["/app/receive", "Receive: your QR and link"],
            ["/app/activity", "Activity"],
            ...(showDeposit ? [["/app/deposit", "Deposit to your Paydeck wallet"]] : []),
            ["/app/settings", "Settings and wallet"],
            ...(state.accountType === "merchant"
              ? [
                  ["/app/invoices", "Invoices"],
                  ["/app/sales", "Sales"],
                ]
              : []),
          ].map(([href, label]) => (
            <Link key={href} href={href} className="inline-flex min-h-11 items-center underline">
              {label}
            </Link>
          ))}
        </nav>
        {state.accountType === "personal" && (
          <div className="space-y-2 border-t border-border pt-4">
            <h2 className="text-lg font-semibold">Accept invoices</h2>
            <p className="text-sm text-muted">Switch this account to Merchant to create invoices and see sales. No second account is needed.</p>
            <UpgradeForm />
          </div>
        )}
        <QrScanner authenticated />
        <LogoutButton />
      </Card>
    </PageShell>
  );
}
