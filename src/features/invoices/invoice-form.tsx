"use client";

import { useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { CopyLink } from "@/features/account/copy-link";

const EXPIRY = [
  ["15m", "15 minutes"],
  ["1h", "1 hour"],
  ["24h", "24 hours"],
] as const;

export function InvoiceForm({ defaultCurrency = "USD" }: { defaultCurrency?: "NGN" | "USD" | "EUR" }) {
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>(defaultCurrency);
  const [expiry, setExpiry] = useState("15m");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{ link: string | null; reference: string; target: string; minimum: string } | null>(null);

  async function submit(e: React.FormEvent, draft = false) {
    e.preventDefault();
    setError("");
    setCreated(null);
    setBusy(true);
    try {
      const res = await fetch("/api/invoices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ description: description.trim(), amount: amount.trim(), currency, expiry, ...(draft ? { draft: true } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message ?? "Could not create the invoice.");
      setCreated({
        link: data.link,
        reference: data.invoice.reference,
        target: data.invoice.settlementTargetUsdcBaseUnits,
        minimum: data.invoice.minimumSettlementUsdcBaseUnits,
      });
      setDescription("");
      setAmount("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the invoice.");
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div className="space-y-3">
        <div className="space-y-2">
          <Notice tone="success">
            {created.link ? "Invoice created. Each invoice can be paid once." : "Draft saved. It is private until you publish it."}
          </Notice>
          {created.link && <CopyLink value={created.link} />}
          <a className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={`/app/invoices/${created.reference}`}>
            {created.link ? "Open invoice and QR" : "Open draft"}
          </a>
        </div>
        <Button type="button" variant="secondary" onClick={() => setCreated(null)}>Create another invoice</Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field id="inv-desc" label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={280} />
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field id="inv-amount" label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <div className="space-y-1.5">
          <label htmlFor="inv-currency" className="text-sm font-medium">Currency</label>
          <select id="inv-currency" className="min-h-11 w-full rounded-lg border border-border bg-bg px-2 text-sm" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option>USD</option>
            <option>NGN</option>
            <option>EUR</option>
          </select>
        </div>
      </div>
      <div className="space-y-1.5">
        <label htmlFor="inv-expiry" className="text-sm font-medium">Expires in</label>
        <select id="inv-expiry" className="min-h-11 w-full rounded-lg border border-border bg-bg px-2 text-sm" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          {EXPIRY.map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" loading={busy} disabled={!description.trim() || !amount.trim()}>Create invoice</Button>
        <Button type="button" variant="secondary" loading={busy} disabled={!description.trim() || !amount.trim()} onClick={(e) => submit(e, true)}>
          Save as draft
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}
