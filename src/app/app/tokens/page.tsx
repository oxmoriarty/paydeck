import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, PageShell } from "@/components/ui";
import { TokenSelector } from "@/features/tokens/token-selector";
import { preferredCurrency } from "@/server/account";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Tokens" };
export const dynamic = "force-dynamic";

export default async function TokensPage() {
  const user = await currentUser();
  if (!user) redirect("/login");
  const state = await onboardingState(user);
  if (state.stage !== "complete") redirect("/signup");
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Pay with</h1>
        <TokenSelector currency={await preferredCurrency(user.id)} />
      </Card>
    </PageShell>
  );
}
