"use client";

import { useEffect, useState } from "react";
import { pickerActions, type PickerPage } from "@/features/wallet/deeplink/picker-actions";
import { browserFlowStore, browserStorage, startDeeplinkFlow } from "@/features/wallet/deeplink/start-flow";
import { parseRememberedWallet, REMEMBERED_WALLET_KEY } from "@/features/wallet/remembered-wallet";
import { findSupportedWallet, isMobileUserAgent } from "@/features/wallet/supported-wallets";
import type { SolanaWallet } from "@/features/wallet/wallet-standard";
import { WALLET_ROW as ROW, WalletButtonLabel as Label } from "@/features/wallet/wallet-buttons";
import { loginWallets } from "./login-wallet-list";

/**
 * One outlined button per supported wallet, always in the same order. Per wallet and platform:
 * installed extension (or wallet app browser): wallet sign in. Phone with no injected wallet: the existing deeplink login for
 * Phantom, Solflare and Backpack, and the existing open-in-app or install link for the others. Desktop without the wallet: install link.
 */
export function LoginWallets({
  detected,
  busy,
  returnTo,
  purpose = "login",
  onSignIn,
  onError,
}: {
  detected: readonly SolanaWallet[];
  busy: boolean;
  returnTo: string;
  /** "login" on the log in page, "link" when onboarding links the first wallet to the new account. */
  purpose?: "login" | "link";
  onSignIn: (wallet: SolanaWallet) => void;
  onError: (message: string) => void;
}) {
  const [page, setPage] = useState<PickerPage | null>(null);
  const [lastUsed, setLastUsed] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    // Read after mount to avoid a server/client hydration mismatch.
    const t = setTimeout(() => {
      setPage({ mobile: isMobileUserAgent(navigator.userAgent), location: { origin: window.location.origin, pathname: window.location.pathname, search: window.location.search } });
      setLastUsed(parseRememberedWallet(browserStorage()?.getItem(REMEMBERED_WALLET_KEY) ?? null)?.walletId ?? null);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  function start(walletId: string) {
    const store = browserFlowStore();
    if (!store) return onError("This browser blocks storage that wallet sign in needs. Allow site data and try again.");
    try {
      const url = startDeeplinkFlow({ store, walletId, purpose, returnPath: returnTo, origin: window.location.origin });
      setStarted(true);
      // Inside the click handler: Android does not reliably open app links from non-gesture navigation.
      window.location.assign(url);
    } catch {
      onError("Could not open the wallet app.");
    }
  }

  return (
    <div className="space-y-2">
      {loginWallets().map((w) => {
        const found = detected.find((d) => findSupportedWallet(d.name)?.id === w.id);
        const badge = lastUsed === w.id;
        if (found) {
          return (
            <button type="button" key={w.id} className={ROW} disabled={busy} onClick={() => onSignIn(found)}>
              <Label wallet={w} detected={found} lastUsed={badge} />
            </button>
          );
        }
        if (!page) {
          return (
            <button type="button" key={w.id} className={ROW} disabled>
              <Label wallet={w} lastUsed={badge} />
            </button>
          );
        }
        const a = pickerActions(w, page, true);
        if (a.deeplink) {
          return (
            <button type="button" key={w.id} className={ROW} disabled={busy} onClick={() => start(w.id)}>
              <Label wallet={w} lastUsed={badge} />
            </button>
          );
        }
        return (
          <a key={w.id} href={a.link.href} target={a.link.external ? "_blank" : undefined} rel="noopener noreferrer" className={ROW}>
            <Label wallet={w} lastUsed={badge} />
          </a>
        );
      })}
      {started && (
        <p className="text-center text-sm text-muted" role="status">
          Return to this browser after approving.
        </p>
      )}
    </div>
  );
}
