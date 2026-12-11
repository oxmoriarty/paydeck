import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { LoginForm } from "@/features/auth/login-form";
import { safeReturnTo } from "@/lib/auth/return-to";

export const metadata: Metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  return (
    <PageShell>
      <LoginForm linkError={error === "link"} returnTo={safeReturnTo(next)} />
    </PageShell>
  );
}
