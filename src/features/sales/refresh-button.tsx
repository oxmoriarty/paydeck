"use client";

import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";

export function RefreshButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      aria-label="Refresh"
      onClick={() => router.refresh()}
      className="inline-flex size-11 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <RefreshCw className="size-5" aria-hidden />
    </button>
  );
}
