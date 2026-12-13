"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { AmountBox } from "@/features/payments/amount-box";
import { useReviewHistory } from "@/features/payments/use-review-history";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { listPayingWallets, onWalletsChange, signOrderTransaction, type SolanaWallet } from "@/features/wallet/wallet-standard";
import { connectFirstWallet } from "@/features/wallet/find-signer";
import { injectedSigningContext } from "@/features/wallet/signing-context";
import { signupUrlFor } from "@/lib/auth/return-to";
import { fromBaseUnitsString } from "@/lib/payments/amount";
import type { QuoteBreakdown } from "@/lib/payments/quote";
import type { PaymentView } from "@/lib/payments/service";

type GuestOrder = {
  payment: PaymentView;
  transaction: string | null;
  requestId: string | null;
  payerWallet: string;
  recipient: { merchantName: string; wallet: string };
  amountUsdcBaseUnits: string;
  quote: QuoteBreakdown | null;
};
type Connected = { wallet: SolanaWallet; account: Parameters<typeof signOrderTransaction>[1] };

const STATUS_TEXT: Record<string, string> = {
  submitted: "Submitted. Waiting for the network",
  confirming: "Confirming on Solana. This can take a short while",
  requires_review: "This payment needs review. Do not pay again",
  failed: "The payment did not go through",
  expired: "The order expired",
};
const POLL_MS = 3000;
const POLL_MAX = 60;

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

/**
 * Guest invoice payment: USDC only, direct transfer to the invoice's merchant wallet. No account is
 * created and the wallet is not linked to anything. The server builds the transaction. Nothing is
 * sent until the guest approves it in their own wallet, after seeing who is paid and how much.
 */
export function GuestInvoiceCheckout({ reference, usdcMint, usdcImageUrl = null, owedUsdcBaseUnits }: { reference: string; usdcMint: string; usdcImageUrl?: string | null; owedUsdcBaseUnits: string }) {
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [busy, setBusy] = useState<"order" | "sign" | null>(null);
  const [needWallet, setNeedWallet] = useState(false);
  const [error, setError] = useState("");
  const [order, setOrder] = useState<GuestOrder | null>(null);
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const connected = useRef<Connected | null>(null);
  const executeKey = useRef("");
  const polling = useRef(false);
  const [here, setHere] = useState<string | null>(null);

  const orderUrl = `/api/public/invoices/${reference}/payment-order`;
  const refresh = useCallback(() => setWallets(listPayingWallets()), []);
  useEffect(() => {
    const t = setTimeout(() => {
      refresh();
      setHere(`/i/${reference}`);
    }, 0);
    const off = onWalletsChange(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refresh, reference]);

  const deeplink = here
    ? { purpose: "pay" as const, returnPath: here, context: { orderUrl, target: {}, guest: true, inputMint: usdcMint, inputAmountBaseUnits: owedUsdcBaseUnits } }
    : undefined;

  async function createOrder() {
    setError("");
    setNeedWallet(false);
    setOrder(null);
    setPayment(null);
    setBusy("order");
    try {
      const signer = await connectFirstWallet(listPayingWallets());
      if (!signer) {
        setNeedWallet(true);
        return;
      }
      const { account } = signer;
      connected.current = signer;
      const res = await postJson(orderUrl, { payerWallet: account.address, idempotencyKey: crypto.randomUUID() });
      if (!res.ok) throw new Error(res.data.message ?? "Could not prepare the payment.");
      const data = res.data as GuestOrder;
      if (data.payerWallet !== account.address) throw new Error("The wallet did not match. Try again.");
      executeKey.current = crypto.randomUUID();
      setOrder(data);
      setPayment(data.payment);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Could not prepare the payment.");
    } finally {
      setBusy(null);
    }
  }

  const poll = useCallback(async (paymentReference: string) => {
    if (polling.current) return;
    polling.current = true;
    try {
      for (let i = 0; i < POLL_MAX; i++) {
        const res = await postJson(`/api/payments/${paymentReference}/reconcile`, {});
        if (res.ok) {
          const p = res.data.payment as PaymentView;
          setPayment(p);
          if (["confirmed", "failed", "expired", "requires_review"].includes(p.status)) return;
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } finally {
      polling.current = false;
    }
  }, []);

  async function signAndPay() {
    if (!order?.transaction || !order.requestId || !connected.current) return;
    setError("");
    setBusy("sign");
    try {
      const signed = await signOrderTransaction(connected.current.wallet, connected.current.account, order.transaction);
      const res = await postJson("/api/payments/execute", {
        ...injectedSigningContext(connected.current.wallet, navigator.userAgent),
        reference: order.payment.reference,
        requestId: order.requestId,
        signedTransaction: signed,
        idempotencyKey: executeKey.current,
        guestWallet: order.payerWallet,
      });
      if (!res.ok) throw new Error(res.data.message ?? "The payment could not be submitted.");
      setPayment(res.data.payment);
      setOrder({ ...order, transaction: null });
      void poll(order.payment.reference);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Signing was cancelled or failed.");
    } finally {
      setBusy(null);
    }
  }

  const confirmed = payment?.status === "confirmed";
  const usdcText = (units: string) => `${fromBaseUnitsString(units, 6)} USDC`;
  const solText = (lamports: string | number) => `${fromBaseUnitsString(String(lamports), 9, 9)} SOL`;
  const q = order?.quote ?? null;
  // Back from review (in-app or the phone or browser back button) returns to the invoice step. The order is dropped, never reused.
  const goBack = useReviewHistory(Boolean(order?.transaction), () => {
    executeKey.current = "";
    setError("");
    setNeedWallet(false);
    setOrder(null);
    setPayment(null);
  });

  return (
    <div className="space-y-4" aria-label="Pay as guest">
      {!order && !payment && (
        <>
          <AmountBox amount={usdcText(owedUsdcBaseUnits)} fixedAmount={{ label: "Invoice amount" }} pill={{ symbol: "USDC", imageUrl: usdcImageUrl }} pillEnabled={false} pillFixed balanceText={null} />
          <p className="text-sm text-muted">Pay with USDC from your own Solana wallet. No account is created and your wallet is not saved.</p>
          {needWallet ? (
            <WalletPicker detected={wallets} purpose="pay" deeplink={deeplink} />
          ) : (
            <Button className="w-full" loading={busy === "order"} disabled={busy !== null} onClick={() => void createOrder()}>
              Review payment
            </Button>
          )}
        </>
      )}

      {order?.transaction && (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted">Paying</dt>
            <dd>{order.recipient.merchantName}</dd>
            <dt className="text-muted">Recipient wallet</dt>
            <dd className="break-all font-mono text-xs">{order.recipient.wallet}</dd>
            <dt className="text-muted">Amount</dt>
            <dd className="tabular-nums">{usdcText(order.amountUsdcBaseUnits)}</dd>
            {q && (
              <>
                <dt className="text-muted">Network fee</dt>
                <dd className="tabular-nums">{solText(q.network.signatureFeeLamports + q.network.prioritizationFeeLamports)}</dd>
                <dt className="text-muted">Recipient USDC account rent</dt>
                <dd className="tabular-nums">{q.ata.recipientUsdcAccountExists ? "Not needed (account exists)" : `${solText(q.ata.rentLamports)} paid by you`}</dd>
              </>
            )}
            <dt className="text-muted">From your wallet</dt>
            <dd className="break-all font-mono text-xs">{order.payerWallet}</dd>
          </dl>
          <p className="text-sm text-muted">A direct USDC transfer. There is no swap. You also pay the small Solana network fee in SOL.</p>
          <div className="flex flex-wrap gap-3">
            <Button variant="secondary" disabled={busy !== null} onClick={goBack}>
              Back
            </Button>
            <Button loading={busy === "sign"} disabled={busy !== null} onClick={signAndPay}>
              Send
            </Button>
          </div>
        </div>
      )}

      {payment && !order?.transaction && (
        <div className="space-y-3" aria-live="polite">
          {confirmed ? (
            <Notice tone="success">Payment confirmed on Solana. Received {payment.receivedUsdcBaseUnits ? usdcText(payment.receivedUsdcBaseUnits) : ""}.</Notice>
          ) : (
            <Notice tone={payment.status === "failed" || payment.status === "expired" ? "error" : "info"}>{payment.failure ?? STATUS_TEXT[payment.status] ?? "Working on it"}</Notice>
          )}
          <a className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={`/receipt/${payment.reference}`}>
            {confirmed ? "View receipt" : "Open payment status"}
          </a>
          {payment.signature && <p className="break-all text-xs text-muted">Transaction {payment.signature}</p>}
          {["submitted", "confirming"].includes(payment.status) && (
            <Button variant="secondary" onClick={() => void poll(payment.reference)}>
              Check status
            </Button>
          )}
          {confirmed && (
            <p className="text-sm text-muted">
              Want an account for later?{" "}
              <a className="underline" href={signupUrlFor(`/receipt/${payment.reference}`)}>
                Create a Paydeck account
              </a>
              . This is optional. Your wallet is only linked if you verify it yourself.
            </p>
          )}
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
