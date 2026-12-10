"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";

/**
 * Releases an invoice held by a payment that Paydeck itself proves failed on Solana. The server
 * re-reads the chain, so this form cannot mark anything Paid and cannot force a release.
 */
export function ReleaseForm({ reference }: { reference: string }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success" | "info"; text: string } | null>(null);
  const reasonOk = reason.trim().length >= 10;

  async function release() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/review/${encodeURIComponent(reference)}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ tone: "error", text: body.message ?? "The invoice was not released. Nothing was changed." });
        return;
      }
      const status = body.invoiceStatus as string | null;
      setMessage({
        tone: "success",
        text:
          body.outcome === "already_released"
            ? "This invoice was already released. Nothing was changed."
            : `Released. The invoice is now ${status ?? "updated"}${status === "expired" ? " because its expiry has passed" : ""}.`,
      });
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: "The request failed. Nothing was changed. Try again." });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <p>
        Paydeck re-reads the transaction from Solana at finalized commitment. The invoice is only released if the transaction is proven failed. An unavailable
        RPC, a pending or a missing transaction never counts as failed. This cannot mark an invoice Paid.
      </p>
      <label className="block">
        Reason (10 to 2000 characters, required)
        <textarea className="mt-1 block w-full rounded border border-border bg-transparent p-2" rows={3} required minLength={10} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {!confirming && (
        <Button type="button" disabled={!reasonOk || busy} onClick={() => setConfirming(true)}>
          Release invoice
        </Button>
      )}
      {confirming && (
        <div role="alertdialog" aria-modal="false" aria-labelledby="release-title" aria-describedby="release-desc" className="space-y-3 rounded border border-border p-3">
          <h3 id="release-title" className="font-semibold">
            Release this invoice?
          </h3>
          <p id="release-desc">The invoice can be paid again if it has not expired. This action is logged with your reason and cannot be undone.</p>
          <div className="flex gap-2">
            <Button type="button" disabled={busy} onClick={release}>
              {busy ? "Checking the chain..." : "Confirm release"}
            </Button>
            <Button type="button" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
