"use client";

import { useState } from "react";
import { tokenPageLink } from "@/lib/market/token-links";

/**
 * Small official CoinGecko or GeckoTerminal logo linking to the token's page (search results only).
 * Sits outside the selectable row button. Falls back to a plain text link if the logo file fails to load.
 */
export function TokenPageLink({ coingeckoId, mint, symbol }: { coingeckoId: string | null; mint: string; symbol: string | null }) {
  const [logoFailed, setLogoFailed] = useState(false);
  const link = tokenPageLink(coingeckoId, mint, symbol);
  if (!link) return null;
  return (
    <a
      href={link.href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={link.label}
      title={link.label}
      onClick={(e) => e.stopPropagation()}
      className="-my-1 inline-flex min-h-11 min-w-11 items-center justify-center text-xs text-muted underline"
    >
      {logoFailed ? (
        link.text
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={link.logoSrc} alt="" width={16} height={16} onError={() => setLogoFailed(true)} className="size-4" />
      )}
    </a>
  );
}
