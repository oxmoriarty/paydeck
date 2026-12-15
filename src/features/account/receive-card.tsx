"use client";

import { useRef, useState } from "react";
import { Check, Copy, Download, Share2 } from "lucide-react";
import { BrandMarkImage } from "@/components/brand-logo";
import { Button } from "@/components/ui";
import { COPY_MANUAL_MESSAGE, copyText } from "./copy-text";

/** The link without its protocol, for the pill. The full link is still what is copied and shared. */
function displayLink(link: string): string {
  const bare = link.replace(/^https?:\/\//, "");
  return bare.length > 40 ? `${bare.slice(0, 24)}...${bare.slice(-12)}` : bare;
}

export function ReceiveCard({ username, link, qr }: { username: string; link: string; qr: string }) {
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  const pill = useRef<HTMLParagraphElement>(null);

  async function copy() {
    const r = await copyText(link, typeof navigator === "undefined" ? undefined : navigator.clipboard);
    setResult(r);
    if (r === "failed" && pill.current) {
      const range = document.createRange();
      range.selectNodeContents(pill.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }

  async function share() {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: `Pay @${username} on Paydeck`, url: link });
      } catch {
        // The payer closed the share sheet. Nothing to do.
      }
      return;
    }
    await copy();
  }

  return (
    <div className="mx-auto flex w-full max-w-[420px] flex-col items-center gap-6 md:rounded-2xl md:border md:border-border md:bg-surface md:p-8">
      <div className="relative rounded-2xl bg-white p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt={`QR code that opens a payment page for @${username}`} width={240} height={240} className="size-60" />
        <span className="absolute left-1/2 top-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-xl bg-bg ring-4 ring-white" data-testid="qr-badge">
          <BrandMarkImage className="h-5" />
        </span>
      </div>
      <div className="space-y-1 text-center">
        <h2 className="text-xl font-semibold">@{username}</h2>
        <p className="text-sm text-muted">Scan to pay me on Paydeck.</p>
      </div>
      <div className="w-full space-y-3">
        <div className="flex min-h-12 w-full items-center gap-2 rounded-full border border-border bg-surface py-1 pl-5 pr-1 md:bg-bg">
          <p ref={pill} title={link} className="min-w-0 flex-1 truncate text-sm tabular-nums">{displayLink(link)}</p>
          <button
            type="button"
            aria-label="Copy link"
            onClick={copy}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-fg hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {result === "copied" ? <Check className="size-5" aria-hidden /> : <Copy className="size-5" aria-hidden />}
          </button>
        </div>
        <p role="status" className="min-h-5 text-center text-sm text-muted">
          {result === "copied" ? "Link copied" : result === "failed" ? COPY_MANUAL_MESSAGE : ""}
        </p>
        <Button type="button" onClick={share} className="min-h-[52px] w-full rounded-xl text-base">
          <Share2 className="size-5" aria-hidden />
          Share
        </Button>
        <a
          href={qr}
          download={`paydeck-${username}.png`}
          className="press mx-auto flex min-h-11 w-fit items-center gap-2 rounded-lg px-3 text-sm text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Download className="size-4" aria-hidden />
          Download QR
        </a>
      </div>
    </div>
  );
}
