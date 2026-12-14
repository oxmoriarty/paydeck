"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { copyText } from "@/features/account/copy-text";

/** Copies a full wallet address. It is a sibling of the row link, never inside it. */
export function CopyAddressButton({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    const result = await copyText(address, typeof navigator === "undefined" ? undefined : navigator.clipboard);
    setCopied(result === "copied");
    if (result === "copied") setTimeout(() => setCopied(false), 1500);
  }
  return (
    <>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy address"
        className="pointer-events-auto relative z-10 -my-2 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      </button>
      <span role="status" className="sr-only">
        {copied ? "Address copied" : ""}
      </span>
    </>
  );
}
