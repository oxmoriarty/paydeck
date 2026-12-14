"use client";

import { useEffect, useState } from "react";
import { Wallet } from "lucide-react";
import { AUTH_CONTROL } from "@/components/auth-shell";
import { pickerActions, type PickerPage } from "@/features/wallet/deeplink/picker-actions";
import { browserFlowStore, browserStorage, startDeeplinkFlow } from "@/features/wallet/deeplink/start-flow";
import { parseRememberedWallet, REMEMBERED_WALLET_KEY } from "@/features/wallet/remembered-wallet";
import { findSupportedWallet, isMobileUserAgent, type SupportedWallet } from "@/features/wallet/supported-wallets";
import type { SolanaWallet } from "@/features/wallet/wallet-standard";
import { loginWallets, WALLET_LOGO } from "./login-wallet-list";

const ROW = `${AUTH_CONTROL} relative flex w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-fg transition-colors hover:bg-[#222226] disabled:cursor-not-allowed disabled:opacity-50`;

function Logo({ wallet, detected }: { wallet: SupportedWallet; detected?: SolanaWallet }) {
  // The wallet's own icon (a data URI it provides through Wallet Standard) wins over the file in public/brand/wallets.
  const src = detected?.icon ?? WALLET_LOGO[wallet.id];
  /* eslint-disable-next-line @next/next/no-img-element */
  return src ? <img src={src} alt="" className="size-5 shrink-0 rounded-[4px] object-contain" /> : <Wallet className="size-5 shrink-0 text-muted" aria-hidden />;
}

function Label({ wallet, detected, lastUsed }: { wallet: SupportedWallet; detected?: SolanaWallet; lastUsed: boolean }) {
  return (
    <>
      <Logo wallet={wallet} detected={detected} />
      <span className="flex-1 truncate text-center">Continue with {wallet.displayName}</span>
      {lastUsed ? <span className="shrink-0 rounded-full bg-border px-2 py-0.5 text-[11px] font-medium text-muted">Last used</span> : <span className="size-5 shrink-0" aria-hidden />}
    </>
  );
}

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
