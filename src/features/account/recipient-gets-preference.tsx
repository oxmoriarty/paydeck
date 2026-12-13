"use client";

import { useState } from "react";
import { Notice } from "@/components/ui";
import { RECIPIENT_GETS_OPTIONS } from "@/lib/payments/recipient-gets";
import type { RecipientGets } from "@/lib/account/preferences";

/** Saves the default for what the recipient gets when a token other than USDC is used. One tap per payment can override it. */
export function RecipientGetsPreference({ initial }: { initial: RecipientGets }) {
  const [value, setValue] = useState<RecipientGets>(initial);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");

  async function change(next: RecipientGets) {
    const previous = value;
    setValue(next);
    setBusy(true);
    setStatus("idle");
    try {
      const res = await fetch("/api/account/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipientGets: next }),
      });
      if (!res.ok) throw new Error("failed");
      setStatus("saved");
    } catch {
      setValue(previous);
      setStatus("error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor="settings-recipient-gets" className="text-sm font-medium">
        When you pay with a token other than USDC
      </label>
      <select
        id="settings-recipient-gets"
        className="min-h-11 w-full rounded-lg border border-border bg-bg px-2 text-sm"
        value={value}
        disabled={busy}
        onChange={(e) => void change(e.target.value as RecipientGets)}
      >
        {RECIPIENT_GETS_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <p className="text-xs text-muted">
        Send as is sends the exact token you choose. Convert to USDC swaps it first, so the recipient gets USDC. You can change this on each payment.
      </p>
      {status === "saved" && <p className="text-xs text-muted" role="status">Saved.</p>}
      {status === "error" && <Notice tone="error">Could not save this setting. Try again.</Notice>}
    </div>
  );
}
