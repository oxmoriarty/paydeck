import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, PageShell } from "@/components/ui";
import { normalizeUsername, USERNAME_PATTERN } from "@/lib/validation/username";

export const metadata: Metadata = { title: "Pay a username", robots: { index: false } };

/**
 * Landing page for a permanent receive QR or link. It performs no account lookup, so it cannot be
 * used to learn whether a username exists. The authenticated payment screen resolves the recipient.
 */
export default async function UsernameLanding({ params }: { params: Promise<{ username: string }> }) {
  const name = normalizeUsername((await params).username);
  if (!USERNAME_PATTERN.test(name)) notFound();
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Pay @{name}</h1>
        <p className="text-sm text-muted">Log in to pay with a token you hold. The recipient receives USDC directly in their own wallet. Paydeck never holds your funds.</p>
        <Link
          href={`/app/pay?to=${encodeURIComponent(name)}`}
          className="press inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-text"
        >
          Continue to payment
        </Link>
        <p className="text-sm text-muted">
          No account yet? <Link href="/signup" className="underline">Create one</Link>. Merchant invoices can be paid without an account.
        </p>
      </Card>
    </PageShell>
  );
}
