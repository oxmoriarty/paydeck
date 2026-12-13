import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageShell } from "@/components/ui";
import { LoginForm } from "@/features/auth/login-form";
import { loginRedirectFor, safeReturnTo } from "@/lib/auth/return-to";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Log in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  // An already signed in visitor skips the form and continues to the validated destination.
  const forward = loginRedirectFor(Boolean(await currentUser()), next, error === "link" || error === "browser");
  if (forward) redirect(forward);
  const returnTo = safeReturnTo(next);
  return (
    <PageShell>
      <LoginForm linkError={error === "link"} browserError={error === "browser"} returnTo={returnTo} />
    </PageShell>
  );
}
