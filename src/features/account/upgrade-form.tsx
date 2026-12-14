"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Notice } from "@/components/ui";

export function UpgradeForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function upgrade() {
    setBusy(true);
    setError("");
    const res = await fetch("/api/account/upgrade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ businessName: name.trim() }) });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(data.message ?? "Could not upgrade this account.");
    router.refresh();
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) setConfirming(true);
      }}
    >
      <Field id="biz" label="Business name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={confirming || busy} hint="Shown to customers on invoices. Your wallet and username stay the same." />
      {confirming ? (
        <div role="alertdialog" aria-labelledby="upgrade-confirm" className="space-y-3 rounded-xl border border-border p-3">
          <p id="upgrade-confirm" className="text-sm font-semibold">
            Switch to Merchant? This can&apos;t be undone.
          </p>
          <div className="flex gap-2">
            <Button type="button" loading={busy} onClick={upgrade}>Confirm</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <Button type="submit" disabled={!name.trim()}>Switch to Merchant</Button>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}
