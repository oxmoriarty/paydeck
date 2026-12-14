"use client";

import { useEffect, useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { Checkout } from "./checkout";

import type { RecipientGets } from "@/lib/account/preferences";
import { parseSolanaAddress } from "@/lib/solana/address";

type Recipient = {
  reference: string;
  username: string | null;
  displayName: string | null;
  accountType: "personal" | "merchant" | null;
  businessName: string | null;
  /** Set when the recipient was a pasted wallet address. The full address, shown to the payer. */
  address?: string;
};

export const ADDRESS_WARNING = "Transfers to an address can't be reversed. Check it carefully.";

/** Pay by username or wallet address: look the recipient up (server issued reference), then check out. */
type TransferInfo = {
  token: { mint: string; symbol: string | null; decimals: number; native: boolean };
  amountBaseUnits: string;
  amountText: string;
  references: string[];
  memo: string | null;
  label: string | null;
  message: string | null;
};

export function PayForm({ initialUsername = "", initialTransferUri = "", defaultCurrency = "USD", defaultRecipientGets = "convert_usdc", sendAsIsAvailable = false, accountId, linkedWalletName = null, verifiedWallet, usdcMint, usdcImageUrl = null, initialToken = null }: { initialToken?: string | null;  accountId?: string; linkedWalletName?: string | null; verifiedWallet?: string; initialUsername?: string; initialTransferUri?: string; defaultCurrency?: "NGN" | "USD" | "EUR"; defaultRecipientGets?: RecipientGets; sendAsIsAvailable?: boolean; usdcMint: string; usdcImageUrl?: string | null }) {
  const [username, setUsername] = useState(initialUsername);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A scanned Solana Pay transfer request, validated by the server. Recipient, token and amount are locked.
  const [transfer, setTransfer] = useState<TransferInfo | null>(null);

  async function loadTransfer(uri: string) {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/payments/transfer-request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uri }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 429 ? "Too many lookups. Try again in a minute." : (data.message ?? "That Solana Pay request cannot be paid."));
      setRecipient(data.transfer.recipient);
      setTransfer(data.transfer);
    } catch (e) {
      setRecipient(null);
      setTransfer(null);
      setError(e instanceof Error ? e.message : "Could not read that Solana Pay request.");
    } finally {
      setBusy(false);
    }
  }

  async function lookup(name: string) {
    setError("");
    setBusy(true);
    try {
      // A wallet address is base58 of 32 bytes (32 to 44 characters). A username is 3 to 20 characters, so the two never overlap.
      const address = parseSolanaAddress(name);
      const res = await fetch("/api/recipients/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(address ? { address } : { username: name.trim().replace(/^@/, "") }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 429 ? "Too many lookups. Try again in a minute." : (data.message ?? "That recipient cannot receive payments."));
      setRecipient(data.recipient);
    } catch (e) {
      setRecipient(null);
      setError(e instanceof Error ? e.message : "Could not look up that recipient.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    // Runs once for a link or QR that carries a username.
    if (!initialUsername && !initialTransferUri) return;
    const t = setTimeout(() => void (initialTransferUri ? loadTransfer(initialTransferUri) : lookup(initialUsername)), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!recipient && busy && initialTransferUri) return <p className="text-sm text-muted" role="status">Checking the Solana Pay request...</p>;

  if (!recipient) {
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void lookup(username);
        }}
      >
        <Field id="recipient" label="Recipient username or wallet address" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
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
        {recipient.address ? (
          <>
            {recipient.username && (
              <>
                <p className="font-semibold">{recipient.businessName ?? recipient.displayName ?? `@${recipient.username}`}</p>
                <p className="text-muted">
                  @{recipient.username}, {recipient.accountType === "merchant" ? "Merchant" : "Personal"} account on Paydeck
                </p>
              </>
            )}
            <p className="mt-2 text-muted">Wallet address</p>
            <p className="break-all font-mono" data-testid="recipient-address">{recipient.address}</p>
            <p className="mt-2 font-semibold" role="note">{ADDRESS_WARNING}</p>
          </>
        ) : (
          <>
            <p className="font-semibold">{recipient.businessName ?? recipient.displayName ?? `@${recipient.username}`}</p>
            <p className="text-muted">
              @{recipient.username}, {recipient.accountType === "merchant" ? "Merchant" : "Personal"} account
            </p>
          </>
        )}
        {!transfer && (
          <button type="button" className="mt-2 min-h-11 text-sm underline" onClick={() => setRecipient(null)}>
            Change recipient
          </button>
        )}
      </div>
      {transfer && (transfer.label || transfer.message || transfer.memo) && (
        <div className="rounded-lg border border-border p-3 text-sm" data-testid="request-text">
          <p className="text-xs text-muted">From the Solana Pay request. Paydeck has not verified this text.</p>
          {transfer.label && <p className="break-words">{transfer.label}</p>}
          {transfer.message && <p className="break-words">{transfer.message}</p>}
          {transfer.memo && <p className="break-words text-muted">Memo: {transfer.memo}</p>}
        </div>
      )}
      <Checkout
        config={{
          orderUrl: "/api/payments/order",
          target: recipient.address ? { addressReference: recipient.reference } : { recipientReference: recipient.reference },
          guest: false,
          fiatEntry: true,
          defaultCurrency,
          defaultRecipientGets,
          sendAsIsAvailable,
          accountId,
          linkedWalletName,
          verifiedWallet,
          usdcMint,
          usdcImageUrl,
          preferredMint: transfer ? null : initialToken,
          transfer: transfer ? { ...transfer.token, amountBaseUnits: transfer.amountBaseUnits, amountText: transfer.amountText, references: transfer.references, memo: transfer.memo } : undefined,
          summarySendAsIs: transfer ? undefined : recipient.address ? "Paid straight to this address. The recipient gets the exact token you send." : "Paid straight to their own wallet. The recipient gets the exact token you send.",
          summary: transfer ? "Solana Pay request. Paid straight to this address." : recipient.address ? "Paid straight to this address. Paying in USDC sends USDC." : "Paid straight to their own wallet. Paying in USDC sends USDC.",
        }}
      />
    </div>
  );
}
