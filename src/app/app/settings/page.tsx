import type { Metadata } from "next";
import { Card, PageShell } from "@/components/ui";
import { RecoverWallet, type RecoverySummary } from "@/features/account/recover-wallet";
import { ReplaceWallet } from "@/features/account/replace-wallet";
import { supabaseRpc } from "@/server/payments";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { user, state } = await requireAccount();
  const recovery = (await supabaseRpc("latest_wallet_recovery", { p_user_id: user.id })) as RecoverySummary;
  const short = `${state.walletAddress.slice(0, 4)}...${state.walletAddress.slice(-4)}`;
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <h2 className="text-lg font-semibold">Wallet</h2>
        <p className="text-sm text-muted">
          Connected wallet: <span className="tabular-nums">{short}</span>
        </p>
        <ReplaceWallet />
        <RecoverWallet recovery={recovery} />
      </Card>
    </PageShell>
  );
}
