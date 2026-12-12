"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { executeFailure } from "@/lib/payments/execute-failure";
import { loginUrlFor } from "@/lib/auth/return-to";
import { TokenSelector } from "@/features/tokens/token-selector";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { listPayingWallets, onWalletsChange, signOrderTransaction, type SolanaWallet } from "@/features/wallet/wallet-standard";
import { connectFirstWallet, findSignerForAddress, WRONG_WALLET_MESSAGE } from "@/features/wallet/find-signer";
import { fromBaseUnitsString, toBaseUnits } from "@/lib/payments/amount";
import { fiatToUsdcBaseUnits, tokenAmountForUsdc } from "@/lib/payments/estimate";
import { invoiceReviewRows } from "@/lib/payments/invoice-review";
import type { QuoteBreakdown } from "@/lib/payments/quote";
import type { PaymentView, RequirementCheck } from "@/lib/payments/service";

type Token = { mint: string; symbol: string | null; decimals: number | null; priceUsd: string | null };
type OrderPayload = {
  payment: PaymentView;
  transaction: string | null;
  requestId: string | null;
  quote: QuoteBreakdown | null;
  requirement?: RequirementCheck;
  payerWallet: string;
};

export type CheckoutConfig = {
  /** Endpoint that creates the order. */
  orderUrl: string;
  /** Extra body fields that name the target (a server issued reference). Never a wallet address for the recipient. */
  target: Record<string, string>;
  /** Guest checkout: the connected wallet is the payer. Account checkout: it must match the verified wallet. */
  guest: boolean;
  /** Invoice checkout: the USDC base units owed (nominal). The payer never enters an amount. */
  owedUsdcBaseUnits?: string;
  /**
   * Invoice checkout: the minimum acceptable USDC settlement. When set the payer only picks a token and the
   * server calculates the input amount. Unset for a normal Pay, which keeps its amount entry.
   */
  minimumUsdcBaseUnits?: string;
  /** Fiat amount entry for a plain username payment. */
  fiatEntry?: boolean;
  /** The account's saved preferred currency, the fixed currency of the amount field. */
  defaultCurrency?: "USD" | "NGN" | "EUR";
  /** Where "Back" on the review screen goes: /app/pay for pay a user, /i/<reference> for an invoice. */
  backHref: string;
  /** Short label for what is being paid, shown above the form. */
  summary?: string;
};
type Connected = { wallet: SolanaWallet; account: Parameters<typeof signOrderTransaction>[1] };

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const STATUS_TEXT: Record<string, string> = {
  awaiting_signature: "Waiting for your signature",
  submitted: "Submitted. Waiting for the network",
  confirming: "Confirming on Solana. This can take a short while",
  requires_review: "This payment needs review. Do not pay again",
  failed: "The payment did not go through",
  expired: "The order expired",
};

const POLL_MS = 3000;
const POLL_MAX = 60;

export function Checkout({ config }: { config: CheckoutConfig }) {
  const [token, setToken] = useState<Token | null>(null);
  const [amount, setAmount] = useState("");
  const [fiatAmount, setFiatAmount] = useState("");
  // Fixed to the account's saved preferred currency. There is no selector here; it is changed in settings.
  const currency = config.defaultCurrency ?? "USD";
  const [rates, setRates] = useState<Record<string, string> | null>(null);
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [needWallet, setNeedWallet] = useState(false);
  const [busy, setBusy] = useState<"quote" | "sign" | null>(null);
  const [error, setError] = useState("");
  const [sessionEnded, setSessionEnded] = useState(false);
  const [order, setOrder] = useState<OrderPayload | null>(null);
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const connected = useRef<Connected | null>(null);
  const executeKey = useRef<string>("");
  const polling = useRef(false);
  const [here, setHere] = useState<string | null>(null);

  const refresh = useCallback(() => setWallets(listPayingWallets()), []);
  useEffect(() => {
    const t = setTimeout(() => {
      refresh();
      setHere(window.location.pathname + window.location.search);
    }, 0);
    const off = onWalletsChange(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refresh]);

  useEffect(() => {
    if (!config.fiatEntry) return;
    let live = true;
    fetch("/api/fx/rates", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("rates"))))
      .then((d) => live && setRates(d.perUsd))
      .catch(() => live && setRates(null));
    return () => {
      live = false;
    };
  }, [config.fiatEntry]);

  // A suggestion only. The server checks the real quote against what is owed.
  const invoiceMode = config.minimumUsdcBaseUnits !== undefined && !config.fiatEntry && !config.guest;
  const suggested = (() => {
    if (invoiceMode) return null;
    if (!token || token.decimals === null || !token.priceUsd) return null;
    const owed = config.fiatEntry
      ? rates?.[currency] && fiatAmount ? fiatToUsdcBaseUnits(fiatAmount, rates[currency]) : null
      : config.owedUsdcBaseUnits ? BigInt(config.owedUsdcBaseUnits) : null;
    return owed === null ? null : tokenAmountForUsdc(owed, token.priceUsd, token.decimals);
  })();
  const suggestedText = suggested !== null && token?.decimals != null ? fromBaseUnitsString(suggested.toString(), token.decimals, token.decimals) : "";

  // Mobile "Connect with <wallet> app": the order is created after connect, so the inputs travel in the flow record.
  const payBase = token && token.decimals !== null ? toBaseUnits(amount, token.decimals) : null;
  const deeplink =
    here && token && (invoiceMode || payBase !== null)
      ? {
          purpose: "pay" as const,
          returnPath: here,
          context: {
            orderUrl: config.orderUrl,
            target: config.target,
            guest: config.guest,
            inputMint: token.mint,
            ...(invoiceMode || payBase === null ? {} : { inputAmountBaseUnits: payBase.toString() }),
          },
        }
      : undefined;

  async function getQuote() {
    setError("");
    setNeedWallet(false);
    setOrder(null);
    setPayment(null);
    if (!token || token.decimals === null) return setError("Choose a token first.");
    // Invoice: the server calculates the input. Nothing the payer could type is sent.
    const base = invoiceMode ? null : toBaseUnits(amount, token.decimals);
    if (!invoiceMode && base === null) return setError(`Enter an amount with at most ${token.decimals} decimal places.`);
    setBusy("quote");
    try {
      // Signed in: the server knows the verified wallet, so nothing is asked of the wallet yet.
      // Guest: the payer is whatever wallet connects, through the wallet's own prompt.
      let guestPayer: string | null = null;
      connected.current = null;
      if (config.guest) {
        const signer = await connectFirstWallet(listPayingWallets());
        if (!signer) {
          setNeedWallet(true);
          return;
        }
        connected.current = signer;
        guestPayer = signer.account.address;
      }
      const res = await postJson(config.orderUrl, {
        ...config.target,
        ...(guestPayer ? { payerWallet: guestPayer } : {}),
        inputMint: token.mint,
        ...(base === null ? {} : { inputAmountBaseUnits: base.toString() }),
        idempotencyKey: crypto.randomUUID(),
      });
      if (!res.ok) {
        const reason = res.data.reasons?.[0]?.message;
        const need = res.data.detail?.requiredInputBaseUnits;
        const have = res.data.detail?.spendableBaseUnits;
        const extra =
          need && have && token.decimals !== null
            ? ` This invoice needs about ${fromBaseUnitsString(need, token.decimals, token.decimals)} ${token.symbol ?? "tokens"} and you can spend ${fromBaseUnitsString(have, token.decimals, token.decimals)}.`
            : "";
        throw new Error(`${reason ?? res.data.message ?? "Could not get a quote."}${extra}`);
      }
      const data = res.data as OrderPayload;
      if (guestPayer && guestPayer !== data.payerWallet) throw new Error("The wallet did not match. Try again.");
      executeKey.current = crypto.randomUUID();
      setOrder(data);
      setPayment(data.payment);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Could not get a quote.");
    } finally {
      setBusy(null);
    }
  }

  const poll = useCallback(async (reference: string) => {
    if (polling.current) return;
    polling.current = true;
    try {
      for (let i = 0; i < POLL_MAX; i++) {
        const res = await postJson(`/api/payments/${reference}/reconcile`, {});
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
    if (!order?.transaction || !order.requestId) return;
    setError("");
    setNeedWallet(false);
    setBusy("sign");
    try {
      if (!connected.current) {
        // Signed in: find the wallet silently. Its account must equal the verified wallet the order was built for.
        connected.current = await findSignerForAddress(listPayingWallets(), order.payerWallet);
        if (!connected.current) {
          setNeedWallet(true);
          return;
        }
      }
      if (connected.current.account.address !== order.payerWallet) {
        connected.current = null;
        throw new Error(WRONG_WALLET_MESSAGE);
      }
      const signed = await signOrderTransaction(connected.current.wallet, connected.current.account, order.transaction);
      const res = await postJson("/api/payments/execute", {
        reference: order.payment.reference,
        requestId: order.requestId,
        signedTransaction: signed,
        idempotencyKey: executeKey.current,
        ...(config.guest ? { guestWallet: order.payerWallet } : {}),
      });
      if (!res.ok) {
        const failure = executeFailure(res, "The payment could not be submitted.");
        if (failure.sessionEnded) {
          // Drop the old order and quote entirely. Nothing is resubmitted. After sign in the flow restarts with a new quote.
          executeKey.current = "";
          connected.current = null;
          setOrder(null);
          setSessionEnded(true);
          setError(failure.message);
          return;
        }
        throw new Error(failure.message);
      }
      setPayment(res.data.payment);
      setOrder({ ...order, transaction: null });
      void poll(order.payment.reference);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Signing was cancelled or failed.");
    } finally {
      setBusy(null);
    }
  }

  const q = order?.quote ?? null;
  const reviewRows = q ? invoiceReviewRows(q, { inputSymbol: token?.symbol ?? null, usdcMint: null }) : null;
  const sol = (lamports: string | number) => fromBaseUnitsString(String(lamports), 9, 9);
  const confirmed = payment?.status === "confirmed";

  return (
    <div className="space-y-5">
      {config.summary && <p className="text-sm text-muted">{config.summary}</p>}
      {!order && !payment && (
        <>
          <TokenSelector currency={currency} onSelect={(t) => setToken(t)} owedUsdcBaseUnits={config.minimumUsdcBaseUnits ?? config.owedUsdcBaseUnits} />
          {invoiceMode && config.owedUsdcBaseUnits && config.minimumUsdcBaseUnits && (
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-muted">Invoice amount</dt>
              <dd className="tabular-nums">{fromBaseUnitsString(config.owedUsdcBaseUnits, 6)} USDC</dd>
              <dt className="text-muted">Minimum acceptable USDC</dt>
              <dd className="tabular-nums">{fromBaseUnitsString(config.minimumUsdcBaseUnits, 6)} USDC</dd>
            </dl>
          )}
          {config.fiatEntry && (
            <Field
              id="fiat"
              label={`Amount to send (${currency})`}
              inputMode="decimal"
              value={fiatAmount}
              onChange={(e) => setFiatAmount(e.target.value)}
              hint={rates ? "Estimated with CoinGecko rates. The recipient receives USDC." : "Exchange rates are unavailable. Enter the token amount below."}
            />
          )}
          {!invoiceMode && (
            <Field
              id="amount"
              label={`Token amount${token?.symbol ? ` (${token.symbol})` : ""}`}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              hint={config.fiatEntry ? "You can edit the suggested amount." : "The recipient receives USDC."}
            />
          )}
          {!invoiceMode && suggestedText && suggestedText !== amount && (
            <Button variant="secondary" onClick={() => setAmount(suggestedText)}>
              Use suggested amount: {suggestedText} {token?.symbol ?? ""}
            </Button>
          )}
          {needWallet ? (
            <WalletPicker detected={wallets} purpose="pay" deeplink={deeplink} />
          ) : (
            <Button className="w-full" loading={busy === "quote"} disabled={busy !== null} onClick={() => void getQuote()}>
              Review payment
            </Button>
          )}
        </>
      )}

      {q && order?.transaction && (
        <div className="space-y-3">
          <p className="text-sm text-muted">Estimates. The final amount is confirmed on Solana after you pay.</p>
          {order.requirement && (
            <Notice tone={order.requirement.worstCaseMeetsMinimum ? "info" : "error"}>
              {order.requirement.worstCaseMeetsMinimum
                ? `This invoice needs at least ${fromBaseUnitsString(order.requirement.minimumUsdcBaseUnits, 6)} USDC.`
                : `This invoice needs at least ${fromBaseUnitsString(order.requirement.minimumUsdcBaseUnits, 6)} USDC. If the price moves, you may send slightly less and the invoice would be Underpaid. It cannot be topped up. Consider a larger amount.`}
            </Notice>
          )}
          {reviewRows && (
            <dl className="grid grid-cols-2 gap-2 text-sm" aria-label="Payment review">
              {reviewRows.map((r) => (
                <div key={r.key} className="contents">
                  <dt className="text-muted">{r.label}</dt>
                  <dd className="break-all tabular-nums">{r.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {!reviewRows && (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted">Recipient gets (est.)</dt>
            <dd className="tabular-nums">{fromBaseUnitsString(q.expectedOutputUsdcBaseUnits, 6)} USDC</dd>
            {q.direct ? (
              <>
                <dt className="text-muted">Network fee</dt>
                <dd className="tabular-nums">{sol(q.network.signatureFeeLamports + q.network.prioritizationFeeLamports)} SOL</dd>
                <dt className="text-muted">Recipient USDC account rent</dt>
                <dd className="tabular-nums">{q.ata.recipientUsdcAccountExists ? "Not needed (account exists)" : `${sol(q.ata.rentLamports)} SOL paid by you`}</dd>
              </>
            ) : (
              <>
                {q.tokenTransferFee && token?.decimals != null && (
                  <>
                    <dt className="text-muted">Token transfer fee (charged by the token)</dt>
                    <dd className="tabular-nums">
                      {fromBaseUnitsString(q.tokenTransferFee.amountBaseUnits, token.decimals, token.decimals)} {token.symbol ?? "tokens"}
                    </dd>
                  </>
                )}
                <dt className="text-muted">Network and account costs (est.)</dt>
                <dd className="tabular-nums">{sol(q.totalSenderCost.solLamports)} SOL</dd>
              </>
            )}
          </dl>
          )}
          {!reviewRows && !q.direct && (
          <details className="rounded-lg border border-border p-3 text-sm">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">Cost details</summary>
            <dl className="grid grid-cols-2 gap-2">
              <dt className="text-muted">Minimum after slippage</dt>
              <dd className="tabular-nums">{q.minimumOutputUsdcBaseUnits ? `${fromBaseUnitsString(q.minimumOutputUsdcBaseUnits, 6)} USDC` : "Not provided"}</dd>
              <dt className="text-muted">Slippage</dt>
              <dd>{q.slippageBps === null ? "Set by Jupiter" : `${q.slippageBps / 100}%`}</dd>
              <dt className="text-muted">Price impact</dt>
              <dd>{q.priceImpactPct === null ? "Unknown" : `${q.priceImpactPct}%`}</dd>
              <dt className="text-muted">Swap fee</dt>
              <dd>{q.fee.totalBps === null ? "Not provided" : `${q.fee.totalBps / 100}%`}</dd>
              <dt className="text-muted">Fee token</dt>
              <dd className="break-all">{q.fee.mint ?? "Not provided"}</dd>
              <dt className="text-muted">Route</dt>
              <dd>{q.router}</dd>
              <dt className="text-muted">Network fees</dt>
              <dd className="tabular-nums">
                {sol(q.network.signatureFeeLamports + q.network.prioritizationFeeLamports)} SOL{q.network.paidBySender ? "" : " (not paid by you)"}
              </dd>
              <dt className="text-muted">Recipient USDC account</dt>
              <dd>{q.ata.recipientUsdcAccountExists ? "Exists" : `New. Rent ${sol(q.ata.rentLamports)} SOL${q.ata.senderPays ? " paid by you" : ""}`}</dd>
            </dl>
            <p className="mt-2 text-muted">{q.fee.note}</p>
            {!q.ata.recipientUsdcAccountExists && (
              <p className="mt-2 text-muted">The recipient owns the new account. Rent is not returned to you.</p>
            )}
          </details>
          )}
          {needWallet ? (
            <WalletPicker detected={wallets} purpose="pay" deeplink={deeplink} />
          ) : (
            <div className="flex flex-wrap gap-3">
              <a href={config.backHref} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-5 text-sm font-semibold">
                Back
              </a>
              <Button loading={busy === "sign"} disabled={busy !== null} onClick={signAndPay}>
                Send
              </Button>
            </div>
          )}
        </div>
      )}

      {payment && !(order?.transaction) && (
        <div className="space-y-2" aria-live="polite">
          {confirmed ? (
            <Notice tone="success">
              Payment confirmed on Solana. Received {payment.receivedUsdcBaseUnits ? fromBaseUnitsString(payment.receivedUsdcBaseUnits, 6) : ""} USDC.
            </Notice>
          ) : (
            <Notice tone={payment.status === "failed" || payment.status === "expired" ? "error" : "info"}>
              {payment.failure ?? STATUS_TEXT[payment.status] ?? "Working on it"}
            </Notice>
          )}
          {payment.status === "confirmed" && (
            <a className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={`/receipt/${payment.reference}`}>
              View receipt
            </a>
          )}
          {payment.signature && (
            <p className="break-all text-xs text-muted">
              Transaction {payment.signature}
            </p>
          )}
          {["submitted", "confirming"].includes(payment.status) && (
            <Button variant="secondary" onClick={() => void poll(payment.reference)}>
              Check status
            </Button>
          )}
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {sessionEnded && here && (
        <a href={loginUrlFor(here, "")} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-5 text-sm font-semibold">
          Sign in
        </a>
      )}
    </div>
  );
}
