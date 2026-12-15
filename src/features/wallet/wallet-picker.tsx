"use client";

import { useEffect, useState } from "react";
import { Notice } from "@/components/ui";
import { loginWallets } from "@/features/auth/login-wallet-list";
import { REMEMBERED_WALLET_KEY, parseRememberedWallet } from "./remembered-wallet";
import { isMobileUserAgent, undetectedWallets } from "./supported-wallets";
import { WALLET_ROW, WalletButtonLabel } from "./wallet-buttons";
import { pickerActions, type PickerPage } from "./deeplink/picker-actions";
import { browserFlowStore, browserStorage, startDeeplinkFlow } from "./deeplink/start-flow";
import type { FlowPurpose } from "./deeplink/flow-store";

/** What a caller needs to offer a wallet button (connect, then sign, then return to this browser). */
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
 * Lists approved wallets that were not detected in this browser, as the same outlined buttons and order as the log in
 * page (Phantom, Solflare, Backpack, Jupiter Wallet, Trust Wallet). On mobile, Phantom, Solflare and Backpack start the
 * deeplink flow when the caller passes `deeplink` ("Continue with <wallet>"), which returns the user to this browser.
 * Other wallets get the open-in-app link ("Open in <wallet> app") or, on desktop, the install link ("Get <wallet>").
 * The detected wallets are rendered by the caller as connect buttons.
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
  const [lastUsed, setLastUsed] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    // Read after mount to avoid a server/client hydration mismatch.
    const t = setTimeout(() => {
      setPage({
        mobile: isMobileUserAgent(navigator.userAgent),
        location: { origin: window.location.origin, pathname: window.location.pathname, search: window.location.search },
      });
      setLastUsed(parseRememberedWallet(browserStorage()?.getItem(REMEMBERED_WALLET_KEY) ?? null)?.walletId ?? null);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const missing = undetectedWallets(detected);
  if (!page || missing.length === 0) return null;
  const missingIds = new Set(missing.map((w) => w.id));

  function start(walletId: string) {
    if (!deeplink) return;
    setError("");
    const store = browserFlowStore();
    if (!store) return setError("This browser blocks storage that wallet sign in needs. Allow site data and try again.");
    try {
      const url = startDeeplinkFlow({ store, walletId, purpose: deeplink.purpose, returnPath: deeplink.returnPath, context: deeplink.context, origin: window.location.origin });
      setStarted(true);
      // Inside the click handler: Android does not reliably open app links from non-gesture navigation.
      window.location.assign(url);
    } catch {
      setError("Could not open the wallet app.");
    }
  }

  const list = (
    <div className="space-y-2">
      {loginWallets()
        .filter((w) => missingIds.has(w.id))
        .map((w) => {
          const a = pickerActions(w, page, !!deeplink, !!deeplink?.needsSignAndSend);
          const badge = lastUsed === w.id;
          if (a.deeplink) {
            return (
              <button type="button" key={w.id} className={WALLET_ROW} onClick={() => start(w.id)}>
                <WalletButtonLabel wallet={w} lastUsed={badge} />
              </button>
            );
          }
          const text = a.link.external ? a.link.label : `Open in ${w.displayName} app`;
          return (
            <a key={w.id} href={a.link.href} target={a.link.external ? "_blank" : undefined} rel="noopener noreferrer" className={WALLET_ROW}>
              <WalletButtonLabel wallet={w} lastUsed={badge} text={text} />
            </a>
          );
        })}
      {started && (
        <p className="text-center text-sm text-muted" role="status">
          Return to this browser after approving.
        </p>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );

  const verb = purpose === "pay" ? "pay" : purpose === "refund" ? "refund" : "connect";

  if (detected.length === 0) {
    return (
      <div data-testid="wallet-picker">
        {list}
      </div>
    );
  }
  return (
    <details className="text-sm" data-testid="wallet-picker">
      <summary className="min-h-11 cursor-pointer py-2 text-muted">Use a different wallet to {verb}</summary>
      {list}
    </details>
  );
}
