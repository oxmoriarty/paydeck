"use client";

import { useState } from "react";

/**
 * A token's CoinGecko logo in a circle. Falls back to the first letter of the symbol when there is
 * no logo URL or the browser fails to load it, so a broken image is never shown.
 */
export function TokenLogo({ symbol, imageUrl, size = 28, className = "" }: { symbol: string | null; imageUrl: string | null; size?: 24 | 28; className?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const box = size === 24 ? "size-6" : "size-7";
  if (imageUrl && failedUrl !== imageUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={imageUrl} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setFailedUrl(imageUrl)} className={`${box} shrink-0 rounded-full ${className}`} />
    );
  }
  return (
    <span aria-hidden className={`flex ${box} shrink-0 items-center justify-center rounded-full bg-border text-xs font-semibold ${className}`}>
      {(symbol ?? "?").slice(0, 1)}
    </span>
  );
}
