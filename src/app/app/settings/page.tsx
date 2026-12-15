import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, AtSign, Mail } from "lucide-react";
import { AccountTypeRow } from "@/features/account/account-type-row";
import { ChangeWallet } from "@/features/account/change-wallet";
import { CurrencyPreference } from "@/features/account/currency-preference";
import { LinkedWalletRow } from "@/features/account/linked-wallet-row";
import { RecipientGetsPreference } from "@/features/account/recipient-gets-preference";
import type { RecoverySummary } from "@/features/account/recover-wallet";
import { SettingRow, SettingsSection } from "@/features/account/setting-row";
import { LogoutButton } from "@/features/auth/logout-button";
import { EmbeddedWalletPanel } from "@/features/embedded/embedded-wallet-panel";
import { embeddedWalletsConfig, walletKindAvailable, walletKindFor } from "@/server/embedded";
import { preferenceStore, preferredCurrency } from "@/server/account";
import { supabaseRpc } from "@/server/payments";
import { PageContainer } from "@/components/page-container";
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
  return (
    <PageContainer className="space-y-6">
      <div className="flex items-center md:hidden">
        <Link
          href="/app"
          aria-label="Back to Home"
          className="-ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <h1 className="flex-1 text-center text-base font-semibold">Settings</h1>
        <span className="size-11" aria-hidden />
      </div>

      <SettingsSection title="Account">
        <SettingRow icon={AtSign} title="Username" description={`@${state.username}`} />
        {user.email && <SettingRow icon={Mail} title="Email" description={user.email} />}
        <AccountTypeRow accountType={state.accountType} />
      </SettingsSection>

      <SettingsSection title="Preferences">
        <CurrencyPreference initial={currency} />
        {recipientGets && <RecipientGetsPreference initial={recipientGets} />}
      </SettingsSection>

      <SettingsSection title="Wallet">
        <LinkedWalletRow address={state.walletAddress} walletKind={walletKind} />
        {walletKind === "embedded" && <EmbeddedWalletPanel address={state.walletAddress} />}
        <ChangeWallet
          key={recovery?.status === "pending" ? recovery.id : "none"}
          userId={user.id}
          walletKind={walletKind}
          embeddedEnabled={embeddedEnabled}
          recovery={recovery}
          merchant={state.accountType === "merchant"}
        />
      </SettingsSection>

      {/* The desktop sidebar has its own Log out. */}
      <div className="rounded-2xl border border-border bg-surface px-4 py-2 md:hidden [&_button]:w-full [&_button]:justify-start [&_button]:!border-0 [&_button]:!bg-transparent [&_button]:!px-0">
        <LogoutButton />
      </div>
    </PageContainer>
  );
}
