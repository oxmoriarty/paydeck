"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Wallet } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { isMobileUserAgent, undetectedWallets } from "./supported-wallets";
import { pickerActions, type PickerPage } from "./deeplink/picker-actions";
import { browserFlowStore, startDeeplinkFlow } from "./deeplink/start-flow";
import type { FlowPurpose } from "./deeplink/flow-store";

/** What a caller needs to offer "Connect with <wallet> app" (connect, then sign, then return to this browser). */
export interface DeeplinkOption {
  purpose: FlowPurpose;
  /** Relative path to open when the flow finishes. */
  returnPath: string;
  /** Small JSON for the flow record (pay: order inputs, refund: payment reference). Never secrets. */
  context?: Record<string, unknown>;
  /** Refund: only wallets whose deeplink supports signAndSendTransaction get the button. */
  needsSignAndSend?: boolean;
}

/**
 * Lists approved wallets that were not detected in this browser. On mobile, Phantom, Solflare and Backpack get
 * "Connect with <wallet> app" (when the caller passes `deeplink`), which returns the user to this browser, plus
 * "Open Paydeck inside <wallet> app instead". Other wallets get the open-in-app or install link and a note that
 * they cannot return the user to their browser. The detected wallets are rendered by the caller as connect buttons.
 */
export function WalletPicker({
  detected,
  purpose = "connect",
  deeplink,
}: {
  detected: readonly { name: string }[];
  purpose?: "connect" | "pay" | "refund";
  deeplink?: DeeplinkOption;
}) {
  const [page, setPage] = useState<PickerPage | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    // Read after mount to avoid a server/client hydration mismatch.
    const t = setTimeout(
      () =>
        setPage({
          mobile: isMobileUserAgent(navigator.userAgent),
          location: { origin: window.location.origin, pathname: window.location.pathname, search: window.location.search },
        }),
      0,
    );
    return () => clearTimeout(t);
  }, []);

  const missing = undetectedWallets(detected);
  if (!page || missing.length === 0) return null;

  function start(walletId: string) {
    if (!deeplink) return;
    setError("");
    const store = browserFlowStore();
    if (!store) return setError("This browser blocks storage that wallet sign in needs. Allow site data and try again.");
    try {
      const url = startDeeplinkFlow({ store, walletId, purpose: deeplink.purpose, returnPath: deeplink.returnPath, context: deeplink.context, origin: window.location.origin });
      setStarted(walletId);
      // Inside the click handler: Android does not reliably open app links from non-gesture navigation.
      window.location.assign(url);
    } catch {
      setError("Could not start the wallet app. Open Paydeck inside the wallet app instead.");
    }
  }

  const list = (
    <ul className="space-y-2">
      {missing.map((w) => {
        const a = pickerActions(w, page, !!deeplink, !!deeplink?.needsSignAndSend);
        return (
          <li key={w.id} className="space-y-2">
            {a.deeplink && (
              <Button variant="secondary" className="w-full justify-start" onClick={() => start(w.id)}>
                <Wallet className="size-4" aria-hidden />
                {a.deeplink.label}
              </Button>
            )}
            <a
              href={a.link.href}
              target={a.link.external ? "_blank" : undefined}
              rel="noopener noreferrer"
              className="flex min-h-11 w-full items-center gap-2 rounded-md border border-border px-3 text-sm text-accent underline"
            >
              <ExternalLink className="size-4" aria-hidden />
              {a.link.label}
            </a>
            {a.note && <p className="text-xs text-muted">{a.note}</p>}
          </li>
        );
      })}
    </ul>
  );

  const anyDeeplink = !!deeplink && page.mobile && missing.some((w) => w.deeplink);
  const hint = page.mobile
    ? anyDeeplink
      ? "No wallet was found in this browser. Connect with a wallet app and you come back to this browser signed in. The wallet app may stay open if it cannot send you back."
      : "No wallet was found in this browser. Open this page inside your wallet app instead. The wallet app uses its own browser, so you may need to log in to Paydeck again there."
    : "No wallet was found in this browser. Install one of the supported wallets, then reload this page.";
  const verb = purpose === "pay" ? "pay" : purpose === "refund" ? "refund" : "connect";

  const extras = (
    <>
      {started && (
        <p className="text-sm text-muted" role="status">
          If you stay in the wallet app, switch back to your browser and tap Try again.
        </p>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );

  if (detected.length === 0) {
    return (
      <div className="space-y-2" data-testid="wallet-picker">
        <p className="text-sm text-muted">{hint}</p>
        {list}
        {extras}
      </div>
    );
  }
  return (
    <details className="text-sm" data-testid="wallet-picker">
      <summary className="min-h-11 cursor-pointer py-2 text-muted">Use a different wallet to {verb}</summary>
      {list}
      {extras}
    </details>
  );
}
