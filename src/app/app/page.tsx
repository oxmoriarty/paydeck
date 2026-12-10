import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, PageShell } from "@/components/ui";
import { LogoutButton } from "@/features/auth/logout-button";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

export default async function AppHome() {
  const user = await currentUser();
  if (!user) redirect("/login");
  const state = await onboardingState(user);
  if (state.stage !== "complete") redirect("/signup");
  const short = `${state.walletAddress.slice(0, 4)}...${state.walletAddress.slice(-4)}`;

  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">@{state.username}</h1>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <dt className="text-muted">Account type</dt>
          <dd className="capitalize">{state.accountType}</dd>
          <dt className="text-muted">Verified wallet</dt>
          <dd className="tabular-nums">{short}</dd>
        </dl>
        <p className="text-sm text-muted">Requests and invoices are not available yet.</p>
        <Link href="/app/pay" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
          Pay a username
        </Link>
        <LogoutButton />
      </Card>
    </PageShell>
  );
}
