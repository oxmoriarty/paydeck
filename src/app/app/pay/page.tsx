import type { Metadata } from "next";
import { Card, PageShell } from "@/components/ui";
import { QrScanner } from "@/features/scanner/qr-scanner";
import { PayForm } from "@/features/payments/pay-form";
import { normalizeUsername, USERNAME_PATTERN } from "@/lib/validation/username";
import { preferredCurrency, recipientGetsDefault } from "@/server/account";
import { usdcMint } from "@/server/payments";
import { usdcLogoUrl } from "@/server/market";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Pay" };
export const dynamic = "force-dynamic";

export default async function PayPage({ searchParams }: { searchParams: Promise<{ to?: string }> }) {
  const { user } = await requireAccount();
  const q = await searchParams;

  const to = q.to && USERNAME_PATTERN.test(normalizeUsername(q.to)) ? normalizeUsername(q.to) : "";
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Pay a username or address</h1>
        <PayForm initialUsername={to} defaultCurrency={await preferredCurrency(user.id)} defaultRecipientGets={await recipientGetsDefault(user.id)} usdcMint={usdcMint()} usdcImageUrl={await usdcLogoUrl(usdcMint())} />
        <QrScanner authenticated />
      </Card>
    </PageShell>
  );
}
