import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeReturnTo } from "@/lib/auth/return-to";
import { PageShell } from "@/components/ui";
import { Onboarding, type InitialStage } from "@/features/onboarding/onboarding";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Sign up" };
export const dynamic = "force-dynamic";

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const returnTo = safeReturnTo((await searchParams).next);
  const user = await currentUser();
  let stage: InitialStage = "account";
  if (user) {
    const state = await onboardingState(user);
    if (state.stage === "complete") redirect(returnTo);
    stage = state.stage;
  }
  return (
    <PageShell>
      <Onboarding initialStage={stage} email={user?.email ?? undefined} returnTo={returnTo} />
    </PageShell>
  );
}
