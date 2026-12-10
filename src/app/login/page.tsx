import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { LoginForm } from "@/features/auth/login-form";

export const metadata: Metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <PageShell>
      <LoginForm linkError={error === "link"} />
    </PageShell>
  );
}
