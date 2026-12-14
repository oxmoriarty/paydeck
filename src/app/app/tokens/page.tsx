import type { Metadata } from "next";
import { Card, PageShell } from "@/components/ui";
import { TokenSelector } from "@/features/tokens/token-selector";
import { preferredCurrency } from "@/server/account";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Tokens" };
export const dynamic = "force-dynamic";

export default async function TokensPage() {
  const { user } = await requireAccount();
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Pay with</h1>
        <TokenSelector currency={await preferredCurrency(user.id)} />
      </Card>
    </PageShell>
  );
}
