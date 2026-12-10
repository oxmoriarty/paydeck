"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Notice } from "@/components/ui";

export function UpgradeForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const res = await fetch("/api/account/upgrade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ businessName: name.trim() }) });
        const data = await res.json().catch(() => ({}));
        setBusy(false);
        if (!res.ok) return setError(data.message ?? "Could not upgrade this account.");
        router.refresh();
      }}
    >
      <Field id="biz" label="Business name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} hint="Shown to customers on invoices. Your wallet and username stay the same." />
      <Button type="submit" loading={busy} disabled={!name.trim()}>Switch to a Merchant account</Button>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}
