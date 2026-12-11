"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { buildMobileLink, isMobileUserAgent, undetectedWallets, type SupportedWallet } from "./supported-wallets";

interface PageInfo {
  mobile: boolean;
  location: { origin: string; pathname: string; search: string };
}

function actionFor(w: SupportedWallet, page: PageInfo): { href: string; label: string } {
  const deep = page.mobile ? buildMobileLink(w, page.location) : null;
  return deep ? { href: deep, label: `Open in ${w.displayName} app` } : { href: w.installUrl, label: `Get ${w.displayName}` };
}

/**
 * Lists approved wallets that were not detected in this browser, as "Open in <wallet> app" (mobile, where the wallet
 * documents a browse link) or "Get <wallet>" (install). Replaces the dead-end "no wallet found" message. The detected
 * wallets are rendered by the caller as connect buttons.
 */
export function WalletPicker({ detected, purpose = "connect" }: { detected: readonly { name: string }[]; purpose?: "connect" | "pay" | "refund" }) {
  const [page, setPage] = useState<PageInfo | null>(null);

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

  const list = (
    <ul className="space-y-2">
      {missing.map((w) => {
        const a = actionFor(w, page);
        return (
          <li key={w.id}>
            <a
              href={a.href}
              target={page.mobile && a.label.startsWith("Open") ? undefined : "_blank"}
              rel="noopener noreferrer"
              className="flex min-h-11 w-full items-center gap-2 rounded-md border border-border px-3 text-sm text-accent underline"
            >
              <ExternalLink className="size-4" aria-hidden />
              {a.label}
            </a>
          </li>
        );
      })}
    </ul>
  );

  const hint = page.mobile
    ? "No wallet was found in this browser. Open this page inside your wallet app instead. The wallet app uses its own browser, so you may need to log in to Paydeck again there."
    : "No wallet was found in this browser. Install one of the supported wallets, then reload this page.";
  const verb = purpose === "pay" ? "pay" : purpose === "refund" ? "refund" : "connect";

  if (detected.length === 0) {
    return (
      <div className="space-y-2" data-testid="wallet-picker">
        <p className="text-sm text-muted">{hint}</p>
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
