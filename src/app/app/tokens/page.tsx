import { DataAttribution } from "@/components/data-attribution";
import type { Metadata } from "next";
import { TokenList } from "@/features/tokens/token-list";
import { preferredCurrency } from "@/server/account";
import { PageContainer } from "@/components/page-container";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Tokens" };
export const dynamic = "force-dynamic";

export default async function TokensPage() {
  const { user } = await requireAccount();
  return (
    <PageContainer className="space-y-4">
      <h1 className="sr-only">Tokens</h1>
      <TokenList currency={await preferredCurrency(user.id)} />
      <DataAttribution />
    </PageContainer>
  );
}
