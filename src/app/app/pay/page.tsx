import type { Metadata } from "next";
import { Card } from "@/components/ui";
import { QrScanner } from "@/features/scanner/qr-scanner";
import { PayForm } from "@/features/payments/pay-form";
import { parseSolanaAddress } from "@/lib/solana/address";
import { parsePreferredToken } from "@/lib/payments/preselect";
import { parseTransferRequest } from "@/lib/solana/solana-pay";
import { normalizeUsername, USERNAME_PATTERN } from "@/lib/validation/username";
import { preferredCurrency, recipientGetsDefault, sendAsIsAvailable, verifiedWalletName } from "@/server/account";
import { usdcMint, walletForUser } from "@/server/payments";
import { usdcLogoUrl } from "@/server/market";
import { PageContainer } from "@/components/page-container";
import { requireAccount } from "@/server/services/page-auth";

export const metadata: Metadata = { title: "Pay" };
export const dynamic = "force-dynamic";

export default async function PayPage({ searchParams }: { searchParams: Promise<{ to?: string; address?: string; sp?: string; token?: string | string[] }> }) {
  const { user } = await requireAccount();
  const q = await searchParams;

  const address = typeof q.address === "string" ? parseSolanaAddress(q.address) : null;
  const to = address ?? (q.to && USERNAME_PATTERN.test(normalizeUsername(q.to)) ? normalizeUsername(q.to) : "");
  // A scanned Solana Pay transfer request. Syntax is checked here, the server validates the rest when the form loads it.
  const sp = typeof q.sp === "string" && q.sp.length <= 512 && parseTransferRequest(q.sp).ok ? q.sp : "";
  // The Pay button on the Tokens page links here with ?token=<mint>. Only a strict base58 32 byte address is used, anything else is ignored.
  const token = parsePreferredToken(q.token);
  const [defaultCurrency, defaultRecipientGets, sendAsIs, linkedWalletName, verifiedWallet, usdcImageUrl] = await Promise.all([
    preferredCurrency(user.id),
    recipientGetsDefault(user.id),
    sendAsIsAvailable(user.id),
    verifiedWalletName(user.id),
    walletForUser(user.id),
    usdcLogoUrl(usdcMint()),
  ]);
  return (
    <PageContainer className="space-y-6">
      <Card>
        <div className="mx-auto w-full max-w-xl space-y-4">
          <h1 className="text-2xl font-semibold">Pay a username or address</h1>
          <PayForm key={`${to}|${sp}`} initialUsername={to} initialTransferUri={sp} initialToken={token} defaultCurrency={defaultCurrency} defaultRecipientGets={defaultRecipientGets} sendAsIsAvailable={sendAsIs} accountId={user.id} linkedWalletName={linkedWalletName} verifiedWallet={verifiedWallet?.wallet} usdcMint={usdcMint()} usdcImageUrl={usdcImageUrl} />
          <QrScanner authenticated />
        </div>
      </Card>
    </PageContainer>
  );
}
