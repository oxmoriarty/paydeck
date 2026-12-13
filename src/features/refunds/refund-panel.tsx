"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { passkeyForSendIfRequired, signOrderWithEmbedded, usesEmbeddedSigner } from "@/features/wallet/embedded-signer";
import { embeddedErrorMessage } from "@/lib/embedded/errors";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { connectWallet, listRefundWallets, onWalletsChange, signAndSendRefund, type SolanaWallet } from "@/features/wallet/wallet-standard";
import { assertRefundSigner, detectRefundCapability, mapWalletError, unsupportedRefundMessage } from "@/lib/wallet/refund-capability";
import { usdc } from "@/lib/format/usdc";
import { fromBaseUnitsString } from "@/lib/payments/amount";
import { REFUND_STATUS_LABEL } from "@/lib/refunds/types";
import type { RefundView } from "@/lib/refunds/types";

const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

const POLL_MS = 4000;
const POLL_MAX = 45;

/** Merchant refund flow: the server builds the transfer, the merchant wallet signs and sends it, the server verifies it. */
export function RefundPanel({ paymentReference, refundableUsdcBaseUnits, payerWallet }: { paymentReference: string; refundableUsdcBaseUnits: string; payerWallet: string }) {
  const [mode, setMode] = useState<"full" | "partial">("full");
  const [amount, setAmount] = useState("");
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refund, setRefund] = useState<RefundView | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const polling = useRef(false);
  const [here, setHere] = useState<string | null>(null);
  // A merchant whose wallet is a Paydeck wallet signs the refund inside Paydeck. Paydeck's server submits it.
  const [embedded, setEmbedded] = useState(false);
  useEffect(() => {
    let live = true;
    void usesEmbeddedSigner({ guest: false }).then((v) => live && setEmbedded(v));
    return () => {
      live = false;
    };
  }, []);

  const refreshWallets = useCallback(() => setWallets(listRefundWallets()), []);
  useEffect(() => {
    const t = setTimeout(() => {
      refreshWallets();
      setHere(window.location.pathname + window.location.search);
    }, 0);
    const off = onWalletsChange(refreshWallets);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refreshWallets]);

  const poll = useCallback(async (reference: string) => {
    if (polling.current) return;
    polling.current = true;
    try {
      for (let i = 0; i < POLL_MAX; i++) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const res = await postJson(`/api/refunds/${reference}/verify`, {});
        if (!res.ok) break;
        setRefund(res.data.refund);
        setUnavailable(Boolean(res.data.verificationUnavailable));
        if (["confirmed", "failed", "requires_review"].includes(res.data.refund.status)) break;
      }
    } finally {
      polling.current = false;
    }
  }, []);

  async function startEmbedded() {
    setError("");
    setBusy(true);
    try {
      const created = await postJson("/api/refunds", { paymentReference, ...(mode === "full" ? { full: true } : { amount: amount.trim() }) });
      if (!created.ok) throw new Error(created.data.message ?? "Could not start the refund.");
      setRefund(created.data.refund);
      // The server names the wallet that must sign. The embedded signer refuses any other address. It signs only: the signed
      // transaction goes to Paydeck's server, which checks it against the refund it built and submits it. There is no
      // browser broadcast and no public RPC.
      const passkey = await passkeyForSendIfRequired(created.data.refund.reference);
      let signed: string;
      try {
        signed = await signOrderWithEmbedded(created.data.signerWallet, created.data.transaction);
      } catch (e) {
        throw new Error(embeddedErrorMessage(e, "The refund was not signed."));
      }
      const verified = await postJson(`/api/refunds/${created.data.refund.reference}/submit-signed`, { signedTransaction: signed, ...(passkey ? { passkey } : {}) });
      if (!verified.ok) throw new Error(verified.data.message ?? "The refund could not be submitted.");
      setRefund(verified.data.refund);
      setUnavailable(Boolean(verified.data.verificationUnavailable));
      void poll(verified.data.refund.reference);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The refund was not sent.");
    } finally {
      setBusy(false);
    }
  }

  async function start(wallet: SolanaWallet) {
    setError("");
    const cap = detectRefundCapability(wallet);
    if (cap.status !== "supported") {
      setError(unsupportedRefundMessage(wallet.name, cap.status));
      return;
    }
    setBusy(true);
    try {
      const created = await postJson("/api/refunds", { paymentReference, ...(mode === "full" ? { full: true } : { amount: amount.trim() }) });
      if (!created.ok) throw new Error(created.data.message ?? "Could not start the refund.");
      const { account } = await connectWallet(wallet);
      assertRefundSigner(account.address, created.data.signerWallet);
      setRefund(created.data.refund);
      let signature: string;
      try {
        signature = await signAndSendRefund(wallet, account, created.data.transaction);
      } catch (e) {
        throw mapWalletError(e);
      }
      const verified = await postJson(`/api/refunds/${created.data.refund.reference}/verify`, { signature });
      if (!verified.ok) throw new Error(verified.data.message ?? "The refund could not be verified yet.");
      setRefund(verified.data.refund);
      setUnavailable(Boolean(verified.data.verificationUnavailable));
      void poll(verified.data.refund.reference);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The refund was not sent.");
    } finally {
      setBusy(false);
    }
  }

  if (refund && refund.status !== "failed") {
    return (
      <div className="space-y-3">
        <Notice tone={refund.status === "confirmed" ? "success" : refund.status === "requires_review" ? "error" : "info"}>
          {REFUND_STATUS_LABEL[refund.status]}. {usdc(refund.amountUsdcBaseUnits)} to {short(refund.destinationWallet)}.
          {refund.failure ? ` ${refund.failure}` : ""}
        </Notice>
        {unavailable && <p className="text-sm text-muted">We could not reach Solana to check this refund. We will keep trying. Reload this page later.</p>}
        {refund.status === "confirmed" && <p className="text-sm text-muted">Reload this page to see the updated refundable amount.</p>}
        {refund.transactionSignature && <p className="break-all text-xs text-muted">Refund transaction {refund.transactionSignature}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <EmbeddedMount />
      <p className="text-sm text-muted">
        A refund is a separate payment. You sign a new USDC transfer from your wallet to the wallet that paid ({short(payerWallet)}). It does not reverse the original payment.
      </p>
      <p className="text-sm">
        Available to refund: <span className="font-semibold tabular-nums">{usdc(refundableUsdcBaseUnits)}</span>
      </p>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Refund amount</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="radio" name="mode" checked={mode === "full"} onChange={() => setMode("full")} />
          Full ({fromBaseUnitsString(refundableUsdcBaseUnits, 6)} USDC)
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="radio" name="mode" checked={mode === "partial"} onChange={() => setMode("partial")} />
          Partial
        </label>
      </fieldset>
      {mode === "partial" && (
        <Field id="refund-amount" label="Amount in USDC" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
      )}
      {refund?.status === "failed" && <Notice tone="error">{refund.failure ?? "The refund did not go through."}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {embedded ? (
        <Button loading={busy} disabled={mode === "partial" && amount.trim() === ""} onClick={startEmbedded}>
          Refund from your Paydeck wallet
        </Button>
      ) : wallets.length === 0 ? (
        <WalletPicker
          detected={wallets}
          purpose="refund"
          deeplink={
            here && (mode === "full" || amount.trim() !== "")
              ? {
                  purpose: "refund",
                  returnPath: here,
                  needsSignAndSend: true,
                  context: { paymentReference, ...(mode === "full" ? { full: true } : { amount: amount.trim() }) },
                }
              : undefined
          }
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {wallets.map((w) => (
            <div key={w.name} className="space-y-1">
              <Button loading={busy} disabled={mode === "partial" && amount.trim() === "" || detectRefundCapability(w).status !== "supported"} onClick={() => start(w)}>
                Refund with {w.name}
              </Button>
              {detectRefundCapability(w).status !== "supported" && <p className="max-w-xs text-xs text-muted">{unsupportedRefundMessage(w.name, detectRefundCapability(w).status as "sign_only")}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
