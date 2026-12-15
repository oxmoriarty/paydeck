import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card } from "@/components/ui";
import { CopyLink } from "@/features/account/copy-link";
import { embeddedWalletsConfig, walletKindFor } from "@/server/embedded";
import { addressQrDataUrl } from "@/server/qr";
import { PageContainer } from "@/components/page-container";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Deposit" };
export const dynamic = "force-dynamic";

/** Deposit into the account's Paydeck wallet. Only for an embedded wallet; everyone else goes to Settings. */
export default async function DepositPage() {
  const { user, state } = await requireAccount();
  if (!embeddedWalletsConfig().enabled || (await walletKindFor(user.id)) !== "embedded") redirect("/app/settings");
  const qr = await addressQrDataUrl(state.walletAddress);
  return (
    <PageContainer className="space-y-6">
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Deposit</h1>
        <p className="text-sm text-muted">Send funds to this Solana address to add them to your Paydeck wallet. Scan the code or copy the address.</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt="QR code of your Paydeck wallet address" width={240} height={240} className="rounded-lg bg-white" />
        <CopyLink value={state.walletAddress} label="Copy address" />
        <p className="text-sm text-muted">
          Your wallet can hold any SPL or Token-2022 token. Whether a token can be used to pay on Paydeck follows Paydeck&apos;s own token rules, so a token you
          can hold may not be payable.
        </p>
      </Card>
    </PageContainer>
  );
}
