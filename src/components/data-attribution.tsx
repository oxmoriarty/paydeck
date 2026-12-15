/** Where the attribution link points. The guide lists "Powered by CoinGecko API" for price and on-chain data. */
export const DATA_ATTRIBUTION_HREF = "https://www.coingecko.com/en/api/?utm_source=paydeck&utm_medium=referral";
export const DATA_ATTRIBUTION_TEXT = "Powered by CoinGecko API";

/**
 * The one CoinGecko attribution line, used once on each page that shows CoinGecko data.
 * Official logo (unmodified, decorative) and the link text name the source. The vertical padding gives a 44px tap target
 * without making the line taller.
 */
export function DataAttribution({ className = "", color = "text-muted" }: { className?: string; color?: string }) {
  return (
    <p className={`text-xs ${color} ${className}`.trim()}>
      <a
        href={DATA_ATTRIBUTION_HREF}
        target="_blank"
        rel="noopener noreferrer"
        className="-my-3.5 inline-flex items-center gap-1.5 py-3.5 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/coingecko.svg" alt="" width={16} height={16} className="size-4" />
        {DATA_ATTRIBUTION_TEXT}
      </a>
    </p>
  );
}
