import type { Metadata } from "next";
import { Card, PageShell } from "@/components/ui";
import { ReplaceWallet } from "@/features/account/replace-wallet";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { state } = await requireAccount();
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
      </Card>
    </PageShell>
  );
}
