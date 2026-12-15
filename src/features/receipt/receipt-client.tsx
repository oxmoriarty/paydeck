"use client";

import { ArrowLeft, Check, Copy, FileText, Image as ImageIcon, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui";
import { copyText } from "@/features/account/copy-text";
import { formatWhen, receiptFileName } from "@/lib/receipt/model";

const subscribe = () => () => {};

/** A time shown in the viewer's own time zone. The server cannot know it, so the text appears after the page loads. */
export function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(subscribe, () => formatWhen(iso), () => "");
  return <time dateTime={iso}>{text}</time>;
}

const ICON_BUTTON =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export function CopyValueButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    const result = await copyText(value, typeof navigator === "undefined" ? undefined : navigator.clipboard);
    setCopied(result === "copied");
    if (result === "copied") setTimeout(() => setCopied(false), 1500);
  }
  return (
    <>
      <button type="button" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`} className={ICON_BUTTON}>
        {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      </button>
      <span role="status" className="sr-only">
        {copied ? `${label} copied` : ""}
      </span>
    </>
  );
}

/** Back arrow for a visitor without an account: the page they came from, or the home page when there is none. */
export function BackButton({ fallback = "/" }: { fallback?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      aria-label="Back"
      onClick={() => (window.history.length > 1 ? router.back() : router.push(fallback))}
      className="press -ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <ArrowLeft className="size-5" aria-hidden />
    </button>
  );
}

/** Bottom sheet on phones and a centered dialog on desktop. The children stay mounted so a refund in progress keeps its state. */
export function RefundDialog({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button variant="secondary" className="flex-1" onClick={() => ref.current?.showModal()}>
        Refund
      </Button>
      <dialog
        ref={ref}
        aria-labelledby="refund-dialog-title"
        onClick={(e) => e.target === ref.current && ref.current.close()}
        className="m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-y-auto rounded-t-2xl border border-border bg-surface p-0 text-fg backdrop:bg-black/70 md:m-auto md:max-w-md md:rounded-2xl"
      >
        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h2 id="refund-dialog-title" className="text-lg font-semibold">
              Refund this payment
            </h2>
            <button type="button" aria-label="Close" onClick={() => ref.current?.close()} className={ICON_BUTTON}>
              <X className="size-5" aria-hidden />
            </button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}

type Format = "png" | "pdf";

/** Shares the receipt file when the device can share files, and otherwise saves it. The server draws the file. */
export function ShareButtons({ reference }: { reference: string }) {
  const [busy, setBusy] = useState<Format | null>(null);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run(format: Format) {
    setError("");
    setBusy(format);
    try {
      const res = await fetch(`/receipt/${encodeURIComponent(reference)}/${format === "png" ? "image" : "pdf"}`, { cache: "no-store" });
      if (!res.ok) throw new Error("failed");
      const blob = await res.blob();
      const name = receiptFileName(reference, format);
      const file = new File([blob], name, { type: blob.type });
      if (typeof navigator !== "undefined" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: "Paydeck receipt" });
          return;
        } catch (e) {
          // Closing the share sheet is not an error. Any other share failure falls back to saving the file.
          if (e instanceof DOMException && e.name === "AbortError") return;
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      if (mounted.current) setError("The receipt could not be created. Try again.");
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-3">
        <Button className="flex-1" loading={busy === "png"} disabled={busy !== null} onClick={() => run("png")}>
          {busy !== "png" && <ImageIcon className="size-4" aria-hidden />}
          Share as image
        </Button>
        <Button variant="secondary" className="flex-1" loading={busy === "pdf"} disabled={busy !== null} onClick={() => run("pdf")}>
          {busy !== "pdf" && <FileText className="size-4" aria-hidden />}
          Share as PDF
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
