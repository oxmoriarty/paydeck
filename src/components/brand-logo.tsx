import Link from "next/link";

/**
 * The Paydeck logo. This is the only place it is drawn. The artwork is `public/brand/paydeck-logo.svg` (wallet and
 * the word PAYDECK, 7668 x 1268) and `public/brand/paydeck-mark.svg` (the wallet only, 1600 x 1248). The letters are
 * white, so use them on a dark background.
 */
export function BrandImage({ className = "h-7" }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a small static SVG, nothing to optimize
  return <img src="/brand/paydeck-logo.svg" alt="Paydeck" width={7668} height={1268} className={`${className} w-auto shrink-0`} />;
}

/** The wallet only, for small spots and the collapsed sidebar. Decorative unless the parent names it. */
export function BrandMarkImage({ className = "h-6" }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a small static SVG, nothing to optimize
  return <img src="/brand/paydeck-mark.svg" alt="" width={1600} height={1248} className={`${className} w-auto shrink-0`} aria-hidden />;
}

/** The logo as a link. `collapsed` shows only the wallet (the sidebar icon rail). */
export function BrandLogo({ href = "/", collapsed = false, className = "" }: { href?: string; collapsed?: boolean; className?: string }) {
  return (
    <Link href={href} aria-label="Paydeck" className={`press inline-flex min-h-11 items-center rounded-lg px-2 ${className}`}>
      {collapsed ? <BrandMarkImage className="h-6" /> : <BrandImage className="h-5 md:h-6" />}
    </Link>
  );
}
