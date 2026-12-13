"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui";
import { COPY_MANUAL_MESSAGE, copyText } from "./copy-text";

export function CopyLink({ value, label = "Copy link" }: { value: string; label?: string }) {
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  const text = useRef<HTMLParagraphElement>(null);

  async function copy() {
    const r = await copyText(value, typeof navigator === "undefined" ? undefined : navigator.clipboard);
    setResult(r);
    if (r === "failed" && text.current) {
      const range = document.createRange();
      range.selectNodeContents(text.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }

  return (
    <div className="space-y-2">
      <p ref={text} className="break-all text-sm tabular-nums">{value}</p>
      <Button type="button" variant="secondary" onClick={copy}>
        {result === "copied" ? "Copied" : label}
      </Button>
      {result === "failed" && <p role="status" className="text-sm text-muted">{COPY_MANUAL_MESSAGE}</p>}
    </div>
  );
}
