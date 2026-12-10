"use client";

import { useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { CopyLink } from "@/features/account/copy-link";

const EXPIRY = [
  ["15m", "15 minutes"],
  ["1h", "1 hour"],
  ["24h", "24 hours"],
  ["7d", "7 days"],
] as const;

export function RequestForm() {
  const [payer, setPayer] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [mint, setMint] = useState("");
  const [description, setDescription] = useState("");
  const [expiry, setExpiry] = useState("24h");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLink("");
    setBusy(true);
    try {
      const res = await fetch("/api/payment-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          payerUsername: payer.trim().replace(/^@/, "") || null,
          amountMode: currency === "USDC" || currency === "TOKEN" ? "token" : "fiat",
          ...(currency === "TOKEN" ? { tokenMint: mint.trim() } : { currency }),
          amount: amount.trim(),
          description: description.trim() || null,
          expiry,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message ?? "Could not create the request.");
      setLink(`${window.location.origin}/app/pay?request=${data.request.reference}`);
      setAmount("");
      setDescription("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field id="payer" label="Payer username (optional)" value={payer} onChange={(e) => setPayer(e.target.value)} autoComplete="off" hint="Leave empty to share a link that any signed in account can pay." />
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field id="req-amount" label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <div className="space-y-1.5">
          <label htmlFor="req-currency" className="text-sm font-medium">Currency</label>
          <select id="req-currency" className="min-h-11 w-full rounded-lg border border-border bg-bg px-2 text-sm" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option>USD</option>
            <option>NGN</option>
            <option>EUR</option>
            <option>USDC</option>
            <option value="TOKEN">Other token</option>
          </select>
        </div>
      </div>
      {currency === "TOKEN" && (
        <Field id="req-mint" label="Token mint address" value={mint} onChange={(e) => setMint(e.target.value)} autoComplete="off" hint="The amount is in this token. You are paid in USDC at the market price when the payer pays. Only eligible tokens with a fresh price can be requested." />
      )}
      <Field id="req-desc" label="Note (optional)" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={280} />
      <div className="space-y-1.5">
        <label htmlFor="req-expiry" className="text-sm font-medium">Expires in</label>
        <select id="req-expiry" className="min-h-11 w-full rounded-lg border border-border bg-bg px-2 text-sm" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          {EXPIRY.map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
      </div>
      <Button type="submit" loading={busy} disabled={!amount.trim() || (currency === "TOKEN" && !mint.trim())}>Create request</Button>
      {error && <Notice tone="error">{error}</Notice>}
      {link && (
        <div className="space-y-2">
          <Notice tone="success">Request created. It moves no funds until the payer completes a payment.</Notice>
          <CopyLink value={link} />
        </div>
      )}
    </form>
  );
}
