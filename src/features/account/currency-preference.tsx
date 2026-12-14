"use client";

import { useState } from "react";
import { Coins } from "lucide-react";
import { Notice } from "@/components/ui";
import { SettingRow, SettingSelect } from "./setting-row";

const CURRENCIES = ["NGN", "USD", "EUR"] as const;

/** Saves the preferred currency on the account (server side). The server validates the code again. */
export function CurrencyPreference({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");

  async function change(next: string) {
    const previous = value;
    setValue(next);
    setBusy(true);
    setStatus("idle");
    try {
      const res = await fetch("/api/account/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currency: next }),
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
      icon={Coins}
      title="Currency"
      htmlFor="settings-currency"
      description="Used for amounts across Paydeck."
      control={
        <SettingSelect id="settings-currency" value={value} disabled={busy} onChange={(e) => void change(e.target.value)}>
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>
              {c}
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
