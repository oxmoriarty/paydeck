import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageShell } from "@/components/ui";
import { Onboarding, type InitialStage } from "@/features/onboarding/onboarding";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Sign up" };
export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const user = await currentUser();
  let stage: InitialStage = "account";
  if (user) {
    const state = await onboardingState(user);
    if (state.stage === "complete") redirect("/app");
    stage = state.stage;
  }
  return (
    <PageShell>
      <Onboarding initialStage={stage} email={user?.email ?? undefined} />
    </PageShell>
  );
}
