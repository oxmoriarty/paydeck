import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, PageShell } from "@/components/ui";
import { PayForm } from "@/features/payments/pay-form";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Pay" };
export const dynamic = "force-dynamic";

export default async function PayPage() {
  const user = await currentUser();
  if (!user) redirect("/login");
  const state = await onboardingState(user);
  if (state.stage !== "complete") redirect("/signup");
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Pay a username</h1>
        <PayForm />
      </Card>
    </PageShell>
  );
}
