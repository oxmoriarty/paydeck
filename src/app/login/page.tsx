import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/features/auth/login-form";
import { loginRedirectFor, safeReturnTo, signupUrlFor } from "@/lib/auth/return-to";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Log in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  // An already signed in visitor skips the form and continues to the validated destination.
  const user = await currentUser();
  const forward = loginRedirectFor(Boolean(user), next, error === "link" || error === "browser");
  if (forward && user) {
    // An unfinished account resumes onboarding at its step first. The destination is kept for afterwards.
    if ((await onboardingState(user)).stage !== "complete") redirect(signupUrlFor(forward));
    redirect(forward);
  }
  const returnTo = safeReturnTo(next);
  return (
    <LoginForm linkError={error === "link"} browserError={error === "browser"} returnTo={returnTo} />
  );
}
