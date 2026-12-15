import { DataAttribution } from "@/components/data-attribution";
import type { Metadata } from "next";
import { TokenList } from "@/features/tokens/token-list";
import { preferredCurrency } from "@/server/account";
import { embeddedWalletsConfig, walletKindFor } from "@/server/embedded";
import { PageContainer } from "@/components/page-container";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Tokens" };
export const dynamic = "force-dynamic";

export default async function TokensPage() {
  const { user } = await requireAccount();
  // The Deposit action shows only where Home shows it: a Paydeck wallet while embedded wallets are enabled.
  const deposit = embeddedWalletsConfig().enabled && (await walletKindFor(user.id)) === "embedded";
  return (
    <PageContainer className="space-y-4">
      <h1 className="sr-only">Tokens</h1>
      <TokenList currency={await preferredCurrency(user.id)} deposit={deposit} />
      <DataAttribution />
    </PageContainer>
  );
}
