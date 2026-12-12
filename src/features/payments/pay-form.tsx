"use client";

import { useEffect, useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { Checkout } from "./checkout";

type Recipient = { reference: string; username: string; displayName: string | null; accountType: "personal" | "merchant"; businessName: string | null };

/** Pay by username: look the recipient up (server issued reference), then check out. */
export function PayForm({ initialUsername = "", defaultCurrency = "USD", usdcMint, usdcImageUrl = null }: { initialUsername?: string; defaultCurrency?: "NGN" | "USD" | "EUR"; usdcMint: string; usdcImageUrl?: string | null }) {
  const [username, setUsername] = useState(initialUsername);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function lookup(name: string) {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/recipients/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: name.trim().replace(/^@/, "") }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 429 ? "Too many lookups. Try again in a minute." : (data.message ?? "That recipient cannot receive payments."));
      setRecipient(data.recipient);
    } catch (e) {
      setRecipient(null);
      setError(e instanceof Error ? e.message : "Could not look up that username.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    // Runs once for a link or QR that carries a username.
    if (!initialUsername) return;
    const t = setTimeout(() => void lookup(initialUsername), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!recipient) {
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void lookup(username);
        }}
      >
        <Field id="recipient" label="Recipient username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        <Button type="submit" loading={busy} disabled={!username.trim()}>
          Find recipient
        </Button>
        {error && <Notice tone="error">{error}</Notice>}
      </form>
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-border p-3 text-sm">
        <p className="font-semibold">{recipient.businessName ?? recipient.displayName ?? `@${recipient.username}`}</p>
        <p className="text-muted">
          @{recipient.username}, {recipient.accountType === "merchant" ? "Merchant" : "Personal"} account
        </p>
        <button type="button" className="mt-2 min-h-11 text-sm underline" onClick={() => setRecipient(null)}>
          Change recipient
        </button>
      </div>
      <Checkout
        config={{
          orderUrl: "/api/payments/order",
          target: { recipientReference: recipient.reference },
          guest: false,
          backHref: "/app/pay",
          fiatEntry: true,
          defaultCurrency,
          usdcMint,
          usdcImageUrl,
          summary: "The recipient receives USDC in their own wallet.",
        }}
      />
    </div>
  );
}
