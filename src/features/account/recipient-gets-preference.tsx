"use client";

import { useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import { Notice } from "@/components/ui";
import { SettingRow, SettingSelect } from "./setting-row";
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
    <SettingRow
      icon={ArrowRightLeft}
      title="Recipient gets"
      htmlFor="settings-recipient-gets"
      description="What people get when you pay with a token other than USDC."
      control={
        <SettingSelect id="settings-recipient-gets" value={value} disabled={busy} onChange={(e) => void change(e.target.value as RecipientGets)}>
          {RECIPIENT_GETS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SettingSelect>
      }
      below={
        <>
          {status === "saved" && <p className="text-xs text-muted" role="status">Saved</p>}
          {status === "error" && <Notice tone="error">Could not save. Try again.</Notice>}
        </>
      }
    />
  );
}
