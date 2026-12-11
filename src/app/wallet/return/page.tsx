"use client";

import { Button, Card, Notice, PageShell } from "@/components/ui";
import { useDeeplinkReturn } from "@/features/wallet/deeplink/use-deeplink-return";

/** Public route wallets redirect to after connect or signMessage. All handling is client side and single use. */
export default function WalletReturnPage() {
  const { view, cancel } = useDeeplinkReturn();
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Wallet</h1>
        {view.phase === "working" && <p className="text-sm text-muted" role="status">Checking the wallet response...</p>}
        {view.phase === "waiting" && (
          <div className="space-y-3">
            <p className="text-sm text-muted" role="status">Waiting for wallet. If you stay in the wallet app, switch back to your browser and tap Try again.</p>
            <div className="flex gap-2">
              <Button onClick={() => window.location.reload()}>Try again</Button>
              <Button variant="secondary" onClick={cancel}>Cancel</Button>
            </div>
          </div>
        )}
        {view.phase === "ready" && (
          <div className="space-y-3">
            <p className="text-sm text-muted">{view.summary ?? "Your wallet is connected. Sign one message to prove you control it. It does not move any funds."}</p>
            <Button className="w-full" onClick={() => window.location.assign(view.url)}>
              {view.summary ? `Continue in ${view.walletName} to approve` : `Continue in ${view.walletName} to sign`}
            </Button>
            <p className="text-sm text-muted">If you stay in the wallet app, switch back to your browser and tap Try again.</p>
          </div>
        )}
        {view.phase === "message" && (
          <div className="space-y-3">
            <Notice tone={view.tone}>{view.text}</Notice>
            <a className="text-accent underline" href={view.next ?? "/login"}>{view.next ? "Back to Paydeck" : "Start again"}</a>
          </div>
        )}
        {view.phase === "done" && (
          <div className="space-y-3">
            <Notice tone="info">{view.text}</Notice>
            <a className="text-accent underline" href={view.next}>Continue</a>
          </div>
        )}
      </Card>
    </PageShell>
  );
}
