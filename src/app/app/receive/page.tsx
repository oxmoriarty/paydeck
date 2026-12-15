import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ReceiveCard } from "@/features/account/receive-card";
import { appUrl, qrDataUrl } from "@/server/qr";
import { PageContainer } from "@/components/page-container";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Receive" };
export const dynamic = "force-dynamic";

export default async function ReceivePage() {
  const { state } = await requireAccount();
  // The QR holds only the permanent username link, never the wallet address. Level H keeps it scannable under the center badge.
  const link = appUrl(`/u/${state.username}`);
  const qr = await qrDataUrl(link, { errorCorrectionLevel: "H" });
  return (
    <PageContainer className="space-y-6">
      <div className="flex items-center md:hidden">
        <Link
          href="/app"
          aria-label="Back to Home"
          className="press -ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <h1 className="flex-1 text-center text-base font-semibold">Receive</h1>
        <span className="size-11" aria-hidden />
      </div>
      <ReceiveCard username={state.username} link={link} qr={qr} />
    </PageContainer>
  );
}
