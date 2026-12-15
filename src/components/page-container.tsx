import type { ReactNode } from "react";

/** The one content width for every signed in page and the receipt details page. Change the width here only. */
export const PAGE_CONTAINER_CLASS = "mx-auto w-full max-w-6xl px-4 py-4 md:px-8 md:pb-8";

export function PageContainer({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <main className={`${PAGE_CONTAINER_CLASS} ${className}`.trim()}>{children}</main>;
}
