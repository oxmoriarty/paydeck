import type { Metadata } from "next";
import { Card, PageShell } from "@/components/ui";
import { CopyLink } from "@/features/account/copy-link";
import { appUrl, qrDataUrl } from "@/server/qr";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Receive" };
export const dynamic = "force-dynamic";

export default async function ReceivePage() {
  const { state } = await requireAccount();
  const link = appUrl(`/u/${state.username}`);
  const qr = await qrDataUrl(link);
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Receive</h1>
        <p className="text-sm text-muted">Your permanent QR and link open a payment screen for @{state.username}. They never contain your wallet address. Payers send any eligible token and you receive USDC.</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt={`QR code that opens a payment page for @${state.username}`} width={240} height={240} className="rounded-lg bg-white" />
        <CopyLink value={link} />
      </Card>
    </PageShell>
  );
}
