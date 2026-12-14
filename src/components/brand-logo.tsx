import Link from "next/link";

/**
 * The Paydeck logo. This is the only place the mark is drawn, so a real logo file replaces it by editing
 * `BrandMark` (the picture) and nothing else. For now the mark is a small lime square next to the name.
 */
export function BrandGlyph({ className = "size-3" }: { className?: string }) {
  return <span className={`${className} shrink-0 rounded-sm bg-primary`} aria-hidden />;
}

export function BrandMark() {
  return (
    <>
      <BrandGlyph />
      <span className="truncate">Paydeck</span>
    </>
  );
}

/** The logo as a link. `collapsed` shows only the picture part (the sidebar icon rail). */
export function BrandLogo({ href = "/", collapsed = false, className = "" }: { href?: string; collapsed?: boolean; className?: string }) {
  return (
    <Link href={href} aria-label="Paydeck" className={`inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-lg font-semibold ${className}`}>
      {collapsed ? <BrandGlyph /> : <BrandMark />}
    </Link>
  );
}
