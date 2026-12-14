import type { Metadata } from "next";
import { Card, PageShell } from "@/components/ui";
import { UpgradeForm } from "@/features/account/upgrade-form";
import { CurrencyPreference } from "@/features/account/currency-preference";
import { RecipientGetsPreference } from "@/features/account/recipient-gets-preference";
import { RecoverWallet, type RecoverySummary } from "@/features/account/recover-wallet";
import { ReplaceWallet } from "@/features/account/replace-wallet";
import { LogoutButton } from "@/features/auth/logout-button";
import { EmbeddedWalletPanel } from "@/features/embedded/embedded-wallet-panel";
import { embeddedWalletsConfig, walletKindAvailable, walletKindFor } from "@/server/embedded";
import { preferenceStore, preferredCurrency } from "@/server/account";
import { supabaseRpc } from "@/server/payments";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { user, state } = await requireAccount();
  const recovery = (await supabaseRpc("latest_wallet_recovery", { p_user_id: user.id })) as RecoverySummary;
  const currency = await preferredCurrency(user.id);
  const store = preferenceStore();
  // Hidden until the database can store it (the embedded wallets migration). Send as is is used meanwhile.
  const recipientGets = (await store.recipientGetsAvailable(user.id)) ? await store.getRecipientGets(user.id) : null;
  // Embedded wallets: shown only when enabled and the database can store the wallet kind. Otherwise this page is unchanged.
  const embeddedEnabled = embeddedWalletsConfig().enabled && (await walletKindAvailable());
  const walletKind = embeddedEnabled ? await walletKindFor(user.id) : "external";
  const short = `${state.walletAddress.slice(0, 4)}...${state.walletAddress.slice(-4)}`;
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <h2 className="text-lg font-semibold">Account</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <dt className="text-muted">Account type</dt>
          <dd className="capitalize">{state.accountType}</dd>
        </dl>
        {state.accountType === "personal" && (
          <section aria-label="Switch to Merchant" className="space-y-2 rounded-xl border border-border p-3">
            <h3 className="text-base font-semibold">Switch to Merchant</h3>
            <p className="text-sm text-muted">Accept invoices. Same wallet and username. You can&apos;t switch back.</p>
            <UpgradeForm />
          </section>
        )}
        <h2 className="text-lg font-semibold">Preferences</h2>
        <CurrencyPreference initial={currency} />
        {recipientGets && <RecipientGetsPreference initial={recipientGets} />}
        <h2 className="text-lg font-semibold">Wallet</h2>
        <p className="text-sm text-muted">
          Connected wallet: <span className="tabular-nums">{short}</span>
        </p>
        {walletKind === "embedded" && <EmbeddedWalletPanel address={state.walletAddress} />}
        <ReplaceWallet userId={user.id} walletKind={walletKind} embeddedEnabled={embeddedEnabled} />
        {walletKind === "external" && <RecoverWallet recovery={recovery} />}
        <div className="border-t border-border pt-4">
          <LogoutButton />
        </div>
      </Card>
    </PageShell>
  );
}
