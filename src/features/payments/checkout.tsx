"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { executeFailure } from "@/lib/payments/execute-failure";
import { loginUrlFor } from "@/lib/auth/return-to";
import { AmountBox } from "@/features/payments/amount-box";
import { TokenModal } from "@/features/tokens/token-modal";
import { TokenSelector } from "@/features/tokens/token-selector";
import { PORTFOLIO_ERROR_TEXT, usePortfolio } from "@/features/tokens/use-portfolio";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { browserFlowStore, browserStorage, startDeeplinkFlow } from "@/features/wallet/deeplink/start-flow";
import { chooseSendRoute, parseRememberedWallet, readRememberedWalletId, REMEMBERED_WALLET_KEY, resolveRememberedWalletId, saveRememberedWallet } from "@/features/wallet/remembered-wallet";
import { isMobileUserAgent, SUPPORTED_WALLETS, type SupportedWalletId } from "@/features/wallet/supported-wallets";
import { embeddedSigningContext, injectedSigningContext, orderWalletId, type SigningContext } from "@/features/wallet/signing-context";
import { listPayingWallets, onWalletsChange, signOrderTransaction, type SolanaWallet } from "@/features/wallet/wallet-standard";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { useReviewHistory } from "@/features/payments/use-review-history";
import { embeddedErrorMessage } from "@/lib/embedded/errors";
import { passkeyForSendIfRequired, signOrderWithEmbedded, usesEmbeddedSigner } from "@/features/wallet/embedded-signer";
import { connectFirstWallet, findSignerForAddress, WRONG_WALLET_MESSAGE } from "@/features/wallet/find-signer";
import { fromBaseUnitsString } from "@/lib/payments/amount";
import { WRAPPED_SOL_MINT } from "@/lib/solana/ata";
import type { RecipientGets } from "@/lib/account/preferences";
import { RECIPIENT_GETS_OPTIONS, showRecipientGets } from "@/lib/payments/recipient-gets";
import {
  amountBoxMessage,
  balanceTooSmall,
  pillEnabled,
  pillPressAction,
  requiredTokenUnits,
  reviewEnabled,
  tokenAfterAmountChange,
  type EligibilityState,
  type PillToken,
  defaultUsdcToken,
} from "@/lib/payments/amount-box";
import { fiatToUsdcBaseUnits } from "@/lib/payments/estimate";
import { invoiceReviewRows } from "@/lib/payments/invoice-review";
import type { QuoteBreakdown } from "@/lib/payments/quote";
import type { PaymentView, RequirementCheck } from "@/lib/payments/service";

type OrderPayload = {
  payment: PaymentView;
  transaction: string | null;
  requestId: string | null;
  quote: QuoteBreakdown | null;
  requirement?: RequirementCheck;
  payerWallet: string;
};

/** The device record without the address check: the address is not known before the order. Only a routing hint (D-48). */
function localRememberedWalletId(accountId: string | null): SupportedWalletId | null {
  try {
    const rec = parseRememberedWallet(browserStorage()?.getItem(REMEMBERED_WALLET_KEY) ?? null);
    return rec && (rec.accountId === null || accountId === null || rec.accountId === accountId) ? rec.walletId : null;
  } catch {
    return null;
  }
}

export type CheckoutConfig = {
  /** Endpoint that creates the order. */
  orderUrl: string;
  /** Extra body fields that name the target (a server issued reference). Never a plain wallet address for the recipient: an address recipient is a signed, expiring addressReference issued by the server. */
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
  /** The USDC mint. USDC is the default token and is paid by direct transfer. */
  usdcMint: string;
  /** CoinGecko logo URL of USDC, fetched on the server, for the default pill when the wallet holds no USDC. */
  usdcImageUrl?: string | null;
  /** Fiat amount entry for a plain username payment. */
  fiatEntry?: boolean;
  /** The account's saved preferred currency, the fixed currency of the amount field. */
  defaultCurrency?: "USD" | "NGN" | "EUR";
  /** The account's default for what the recipient gets when a token other than USDC is used. Send as is when unset. */
  defaultRecipientGets?: RecipientGets;
  /** Whether the server can create Send as is orders. When false the "Recipient gets" control is hidden and Convert to USDC is used. */
  sendAsIsAvailable?: boolean;
  /** Signed in account id. Binds the remembered wallet on this device to the account. */
  accountId?: string;
  /** Wallet Standard name the server stored for the verified wallet (for example "Solflare"). Not a secret. */
  linkedWalletName?: string | null;
  /** Short label for what is being paid, shown above the form. */
  summary?: string;
  /** Replaces the summary while Send as is is the chosen mode. */
  summarySendAsIs?: string;
  /**
   * A validated Solana Pay transfer request. Recipient, token and amount are locked: the payer cannot edit them, nothing
   * is converted, and the order is always a direct transfer of exactly this token amount with the references and memo.
   */
  transfer?: LockedTransfer;
};

export type LockedTransfer = {
  mint: string;
  symbol: string | null;
  decimals: number;
  amountBaseUnits: string;
  amountText: string;
  references: string[];
  memo: string | null;
};
type Connected = { wallet: SolanaWallet; account: Parameters<typeof signOrderTransaction>[1] };

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const SEND_AS_IS_UNAVAILABLE_TEXT = "Send as is isn't available right now. Choose Convert to USDC or try again later.";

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
  // The token the payer picked in the modal. Null means the default, USDC.
  const [chosen, setChosen] = useState<PillToken | null>(null);
  const [fiatAmount, setFiatAmount] = useState("");
  // Fixed to the account's saved preferred currency. There is no selector here; it is changed in settings.
  const currency = config.defaultCurrency ?? "USD";
  const [rates, setRates] = useState<Record<string, string> | null>(null);
  const [ratesFailed, setRatesFailed] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  // The per payment choice. Null means the account default.
  const [recipientChoice, setRecipientChoice] = useState<RecipientGets | null>(null);
  const [revertedFrom, setRevertedFrom] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [elig, setElig] = useState<{ key: string; status: "eligible" | "rejected" | "error"; message: string } | null>(null);
  const portfolio = usePortfolio(currency);
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [needWallet, setNeedWallet] = useState(false);
  // The direct wallet app attempt failed, so a small link offers the wallet picker.
  const [directFailed, setDirectFailed] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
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
    if (!config.fiatEntry || config.transfer) return;
    let live = true;
    fetch("/api/fx/rates", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("rates"))))
      .then((d) => {
        if (!live) return;
        setRates(d.perUsd);
        setRatesFailed(false);
      })
      .catch(() => {
        if (!live) return;
        setRates(null);
        setRatesFailed(true);
      });
    return () => {
      live = false;
    };
  }, [config.fiatEntry, config.transfer]);

  const locked = config.transfer ?? null;
  const lockedBody = locked
    ? {
        ...(locked.mint === config.usdcMint ? {} : { recipientGets: "send_as_is" as const }),
        ...(locked.references.length > 0 ? { references: locked.references } : {}),
        ...(locked.memo ? { memo: locked.memo } : {}),
      }
    : null;
  const invoiceMode = config.minimumUsdcBaseUnits !== undefined && !config.fiatEntry && !config.guest;
  // USDC the payment must cover. An invoice is sized by its minimum (worst case), normal Pay by the typed amount.
  const owedUsdc: bigint | null = invoiceMode
    ? BigInt(config.minimumUsdcBaseUnits ?? "0")
    : rates?.[currency] && fiatAmount.trim()
      ? fiatToUsdcBaseUnits(fiatAmount.trim(), rates[currency])
      : null;
  const usdcRow = portfolio.data?.tokens.find((t) => t.mint === config.usdcMint);
  const defaultToken: PillToken | null = portfolio.data ? defaultUsdcToken(config.usdcMint, usdcRow, config.usdcImageUrl) : null;
  const token = chosen ?? defaultToken;
  // The control exists only for a plain payment in a token other than USDC. An invoice always settles USDC.
  const choiceApplies = !config.guest && showRecipientGets({ tokenMint: token?.mint ?? null, usdcMint: config.usdcMint, invoice: invoiceMode });
  // The control is shown only when the server can create Send as is orders.
  const showChoice = choiceApplies && config.sendAsIsAvailable === true;
  const recipientGets: RecipientGets = showChoice ? (recipientChoice ?? config.defaultRecipientGets ?? "convert_usdc") : "convert_usdc";
  // Always explicit for a plain payment in another token, so the server never applies a default the payer did not see.
  const choiceBody = choiceApplies ? { recipientGets } : {};
  const sendAsIs = showChoice && recipientGets === "send_as_is";
  const sendMode = { sendAsIs };
  // Convert to USDC: a suggestion with a slippage buffer, the server checks the real quote. Send as is: the exact amount at the CoinGecko price.
  const need = token ? requiredTokenUnits(token, owedUsdc, config.usdcMint, sendMode) : null;
  const needText = need === null ? null : need.toString();
  const short = token ? balanceTooSmall(token, owedUsdc, config.usdcMint, sendMode) : false;
  const tokenMint = token?.mint ?? null;

  // Server eligibility for the selected token at this amount. Debounced so typing does not hit the rate limit.
  const checkKey = tokenMint && needText !== null && !short ? `${tokenMint}:${needText}:${sendAsIs ? "as_is" : "swap"}:${attempt}` : null;
  useEffect(() => {
    if (!tokenMint || needText === null || short) return;
    const key = `${tokenMint}:${needText}:${sendAsIs ? "as_is" : "swap"}:${attempt}`;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/tokens/eligibility", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mint: tokenMint, amountBaseUnits: needText, ...(config.minimumUsdcBaseUnits ? { minimumUsdcBaseUnits: config.minimumUsdcBaseUnits } : {}), ...(sendAsIs ? { recipientGets: "send_as_is" } : {}) }),
          signal: ctl.signal,
        });
        const body = (await res.json().catch(() => ({}))) as { status?: string; reasons?: { message: string }[]; message?: string };
        if (ctl.signal.aborted) return;
        if (!res.ok) setElig({ key, status: "error", message: body.message ?? "This token could not be checked right now." });
        else if (body.status === "rejected") setElig({ key, status: "rejected", message: body.reasons?.[0]?.message ?? "This token cannot be used for this payment." });
        else setElig({ key, status: "eligible", message: "" });
      } catch {
        if (!ctl.signal.aborted) setElig({ key, status: "error", message: "This token could not be checked right now." });
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [tokenMint, needText, short, attempt, config.minimumUsdcBaseUnits, sendAsIs]);
  const eligibility: EligibilityState = checkKey === null ? "idle" : elig?.key === checkKey ? elig.status : "checking";
  const canReview = locked !== null || reviewEnabled({ owedUsdcBaseUnits: owedUsdc, token, eligibility, usdcMint: config.usdcMint, sendAsIs });
  const boxMessage = amountBoxMessage({ owedUsdcBaseUnits: owedUsdc, token, eligibility, rejectionText: elig?.message ?? "", usdcMint: config.usdcMint, sendAsIs });

  function changeAmount(value: string) {
    setFiatAmount(value);
    const next = rates?.[currency] && value.trim() ? fiatToUsdcBaseUnits(value.trim(), rates[currency]) : null;
    // A chosen token that can no longer cover the new amount goes back to USDC, which is then checked again.
    if (chosen && tokenAfterAmountChange(chosen, next, config.usdcMint, sendMode) === "revert_to_usdc") {
      setRevertedFrom(chosen.symbol ?? "The chosen token");
      setChosen(null);
    }
  }

  // Mobile "Connect with <wallet> app": the order is created after connect, so the inputs travel in the flow record.
  const payBase = need;
  const deeplink =
    here && locked
      ? {
          purpose: "pay" as const,
          returnPath: here,
          context: {
            orderUrl: config.orderUrl,
            target: config.target,
            guest: false,
            inputMint: locked.mint,
            inputAmountBaseUnits: locked.amountBaseUnits,
            ...lockedBody,
          },
        }
      : here && token && (invoiceMode || payBase !== null)
      ? {
          purpose: "pay" as const,
          returnPath: here,
          context: {
            orderUrl: config.orderUrl,
            target: config.target,
            guest: config.guest,
            inputMint: token.mint,
            ...choiceBody,
            ...(invoiceMode || payBase === null ? {} : { inputAmountBaseUnits: payBase.toString() }),
          },
        }
      : undefined;

  async function getQuote() {
    setError("");
    setNeedWallet(false);
    setOrder(null);
    setPayment(null);
    if (!locked && (!token || token.decimals === null)) return setError("Choose a token first.");
    // Invoice: the server calculates the input. Nothing is sent. Normal Pay: the amount is computed from the entered value.
    // A transfer request: the exact requested token amount.
    const base = locked ? BigInt(locked.amountBaseUnits) : invoiceMode ? null : need;
    if (!invoiceMode && base === null) return setError("Enter an amount first.");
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
      // The wallet this device will sign with, so the server can choose the route set (D-48). Signed in swaps only.
      const signingWallet = config.guest
        ? undefined
        : orderWalletId({
            embedded: await usesEmbeddedSigner({ guest: false }),
            injected: listPayingWallets(),
            rememberedId: resolveRememberedWalletId(localRememberedWalletId(config.accountId ?? null), config.linkedWalletName),
          });
      const res = await postJson(config.orderUrl, {
        ...config.target,
        ...(signingWallet ? { signingWallet } : {}),
        ...(guestPayer ? { payerWallet: guestPayer } : {}),
        inputMint: locked ? locked.mint : (token as PillToken).mint,
        ...(lockedBody ?? choiceBody),
        ...(base === null ? {} : { inputAmountBaseUnits: base.toString() }),
        idempotencyKey: crypto.randomUUID(),
      });
      if (!res.ok) {
        if (res.data.error === "send_as_is_unavailable") throw new Error(SEND_AS_IS_UNAVAILABLE_TEXT);
        const reason = res.data.reasons?.[0]?.message;
        const need = res.data.detail?.requiredInputBaseUnits;
        const have = res.data.detail?.spendableBaseUnits;
        const extra =
          need && have && token && token.decimals !== null
            ? ` This payment needs about ${fromBaseUnitsString(need, token.decimals, token.decimals)} ${token.symbol ?? "tokens"} and you can spend ${fromBaseUnitsString(have, token.decimals, token.decimals)}.`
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
    setDirectFailed(false);
    setBusy("sign");
    try {
      // A signed in account whose wallet is a Paydeck wallet (Openfort) signs inside Paydeck, sign-only. Everyone else, including
      // every guest, signs with the external wallet exactly as before.
      const embedded = await usesEmbeddedSigner({ guest: Boolean(config.guest) });
      let signed: string;
      let signing: SigningContext | undefined;
      let passkey: Awaited<ReturnType<typeof passkeyForSendIfRequired>>;
      if (embedded) {
        signing = embeddedSigningContext();
        // Paydeck passkey check (off by default): confirmed first, then the wallet signs, then the server verifies it again.
        passkey = await passkeyForSendIfRequired(order.payment.reference);
        try {
          signed = await signOrderWithEmbedded(order.payerWallet, order.transaction);
        } catch (e) {
          throw new Error(embeddedErrorMessage(e, "Signing was cancelled or failed."));
        }
      } else {
        if (!connected.current) {
          // Signed in. An injected wallet is used as before. With none (a phone browser), the wallet app this device used for the
          // verified wallet is opened directly by this tap, with no chooser. Anything else shows the picker.
          const injected = listPayingWallets();
          const storage = browserStorage();
          const rememberedId = resolveRememberedWalletId(readRememberedWalletId(storage, order.payerWallet, config.accountId ?? null), config.linkedWalletName);
          const route = chooseSendRoute({ injectedWalletCount: injected.length, rememberedWalletId: rememberedId, mobile: isMobileUserAgent(navigator.userAgent) });
          if (route.kind === "picker") {
            setNeedWallet(true);
            return;
          }
          if (route.kind === "deeplink") {
            const store = browserFlowStore();
            if (!deeplink || !store) {
              setError("Could not open your wallet app from here.");
              setDirectFailed(true);
              return;
            }
            try {
              // A new flow with a fresh key: connect, then sign. Nothing is resubmitted and no earlier session is reused.
              const url = startDeeplinkFlow({ store, walletId: route.walletId, purpose: deeplink.purpose, returnPath: deeplink.returnPath, context: deeplink.context, origin: window.location.origin });
              saveRememberedWallet(storage, { walletId: route.walletId, address: order.payerWallet, accountId: config.accountId ?? null });
              setOpening(SUPPORTED_WALLETS.find((w) => w.id === route.walletId)?.displayName ?? "your wallet");
              // Inside the Send tap: Android does not reliably open app links from non-gesture navigation.
              window.location.assign(url);
            } catch {
              setError("Could not open your wallet app from here.");
              setDirectFailed(true);
            }
            return;
          }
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
        signing = injectedSigningContext(connected.current.wallet, navigator.userAgent);
        signed = await signOrderTransaction(connected.current.wallet, connected.current.account, order.transaction);
      }
      const res = await postJson("/api/payments/execute", {
        ...(signing ?? {}),
        reference: order.payment.reference,
        requestId: order.requestId,
        signedTransaction: signed,
        idempotencyKey: executeKey.current,
        ...(config.guest ? { guestWallet: order.payerWallet } : {}),
        ...(passkey ? { passkey } : {}),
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
  // Back from review (the in-app button, or the phone or browser back button) returns to the amount and token step. The inputs
  // stay in state. The unsigned order is dropped and never reused: a new review builds a new one.
  const reviewing = Boolean(q && order?.transaction);
  const goBack = useReviewHistory(reviewing, () => {
    executeKey.current = "";
    setError("");
    setNeedWallet(false);
    setDirectFailed(false);
    setOpening(null);
    setOrder(null);
    setPayment(null);
  });

  return (
    <div className="space-y-5">
      {!config.guest && <EmbeddedMount />}
      {(sendAsIs ? (config.summarySendAsIs ?? config.summary) : config.summary) && <p className="text-sm text-muted">{sendAsIs ? (config.summarySendAsIs ?? config.summary) : config.summary}</p>}
      {!order && !payment && (
        <>
          {locked && (
            <>
              <dl className="grid grid-cols-2 gap-2 text-sm" aria-label="Solana Pay request">
                <dt className="text-muted">Amount</dt>
                <dd className="font-semibold tabular-nums" data-testid="locked-amount">{locked.amountText} {locked.symbol ?? "tokens"}</dd>
                <dt className="text-muted">Token</dt>
                <dd className="break-all font-mono text-xs">{locked.mint === config.usdcMint ? "USDC" : locked.mint === WRAPPED_SOL_MINT ? "SOL" : locked.mint}</dd>
              </dl>
              <p className="text-xs text-muted">This amount and token come from the request and cannot be changed. The recipient gets exactly this, sent as is. Nothing is converted.</p>
            </>
          )}
          {!locked && <>
          <AmountBox
            amount={invoiceMode && config.owedUsdcBaseUnits ? `${fromBaseUnitsString(config.owedUsdcBaseUnits, 6)} USDC` : fiatAmount}
            fixedAmount={invoiceMode ? { label: "Invoice amount" } : undefined}
            currency={currency}
            onAmountChange={changeAmount}
            pill={{ symbol: token?.symbol ?? "USDC", imageUrl: token?.imageUrl ?? config.usdcImageUrl ?? null }}
            pillEnabled={pillEnabled(owedUsdc) && (portfolio.data !== null || portfolio.failed)}
            balanceText={token ? token.spendableText : null}
            expanded={modalOpen}
            hintOnPress={!invoiceMode && pillPressAction(owedUsdc, portfolio.data !== null || portfolio.failed) === "hint"}
            onPillClick={() => setModalOpen(true)}
          />
          <TokenModal open={modalOpen} onClose={() => setModalOpen(false)}>
            <TokenSelector
              variant="modal"
              currency={currency}
              portfolio={portfolio}
              usdcMint={config.usdcMint}
              owedUsdcBaseUnits={owedUsdc === null ? undefined : owedUsdc.toString()}
              selectedMint={token?.mint ?? null}
              onSelect={(t) => {
                setChosen(t.mint === config.usdcMint ? null : t);
                setRevertedFrom(null);
                setModalOpen(false);
              }}
            />
          </TokenModal>
          {showChoice && (
            <div className="space-y-1.5">
              <div role="radiogroup" aria-label="Recipient gets" className="grid grid-cols-2 gap-1 rounded-lg border border-border p-1">
                {RECIPIENT_GETS_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={recipientGets === o.value}
                    className={`min-h-11 rounded-md px-2 text-sm font-semibold ${recipientGets === o.value ? "bg-primary text-white" : "text-muted"}`}
                    onClick={() => setRecipientChoice(o.value)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted">
                {sendAsIs ? `The recipient gets ${token?.symbol ?? "this token"}, sent as is. No swap.` : "Your token is swapped to USDC first. The recipient gets USDC."}
              </p>
            </div>
          )}
          {config.fiatEntry && (
            <p className="text-sm text-muted">
              {ratesFailed ? "Exchange rates are unavailable right now. Try again shortly." : "Estimated with CoinGecko rates."}
            </p>
          )}
          {portfolio.failed && (
            <>
              <Notice tone="error">{PORTFOLIO_ERROR_TEXT[portfolio.reason ?? "unknown"]}</Notice>
              {portfolio.retry && (
                <Button variant="secondary" onClick={portfolio.retry}>
                  Try again
                </Button>
              )}
            </>
          )}
          {revertedFrom && !boxMessage && <Notice tone="info">{revertedFrom} no longer covers this amount. Switched back to USDC.</Notice>}
          {boxMessage && <Notice tone="error">{boxMessage}</Notice>}
          {eligibility === "error" && (
            <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              Check again
            </Button>
          )}
          {eligibility === "checking" && <p className="text-sm text-muted" role="status">Checking {token?.symbol ?? "token"}...</p>}
          {invoiceMode && config.owedUsdcBaseUnits && config.minimumUsdcBaseUnits && (
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-muted">Minimum acceptable USDC</dt>
              <dd className="tabular-nums">{fromBaseUnitsString(config.minimumUsdcBaseUnits, 6)} USDC</dd>
            </dl>
          )}
          </>}
          {needWallet ? (
            <WalletPicker detected={wallets} purpose="pay" deeplink={deeplink} />
          ) : (
            <Button className="w-full" loading={busy === "quote"} disabled={busy !== null || !canReview} onClick={() => void getQuote()}>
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
          {!reviewRows && q.sendAsIs && (
            <dl className="grid grid-cols-2 gap-2 text-sm" aria-label="Payment review">
              <dt className="text-muted">You send</dt>
              <dd className="tabular-nums">{fromBaseUnitsString(q.inputAmountBaseUnits, q.sendAsIs.decimals, q.sendAsIs.decimals)} {q.sendAsIs.symbol ?? "tokens"}</dd>
              <dt className="text-muted">Recipient gets</dt>
              <dd className="tabular-nums">{fromBaseUnitsString(q.sendAsIs.receivedBaseUnits, q.sendAsIs.decimals, q.sendAsIs.decimals)} {q.sendAsIs.symbol ?? "tokens"}</dd>
              {q.tokenTransferFee && (
                <>
                  <dt className="text-muted">Token transfer fee (charged by the token)</dt>
                  <dd className="tabular-nums">{fromBaseUnitsString(q.tokenTransferFee.amountBaseUnits, q.sendAsIs.decimals, q.sendAsIs.decimals)} {q.sendAsIs.symbol ?? "tokens"}</dd>
                </>
              )}
              <dt className="text-muted">Network fee</dt>
              <dd className="tabular-nums">{sol(q.network.signatureFeeLamports + q.network.prioritizationFeeLamports)} SOL</dd>
              {!q.ata.recipientUsdcAccountExists && (
                <>
                  <dt className="text-muted">Recipient {q.sendAsIs.symbol ?? "token"} account rent</dt>
                  <dd className="tabular-nums">{sol(q.ata.rentLamports)} SOL paid by you</dd>
                </>
              )}
            </dl>
          )}
          {!reviewRows && !q.sendAsIs && (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            {token?.decimals != null && (
              <>
                <dt className="text-muted">You send</dt>
                <dd className="tabular-nums">
                  {fromBaseUnitsString(q.inputAmountBaseUnits, token.decimals, token.decimals)} {token.symbol ?? "tokens"}
                </dd>
              </>
            )}
            <dt className="text-muted">Recipient gets (est.)</dt>
            <dd className="tabular-nums">{fromBaseUnitsString(q.expectedOutputUsdcBaseUnits, 6)} USDC</dd>
            {q.direct ? (
              <>
                <dt className="text-muted">Network fee</dt>
                <dd className="tabular-nums">{sol(q.network.signatureFeeLamports + q.network.prioritizationFeeLamports)} SOL</dd>
                {!q.ata.recipientUsdcAccountExists && (
                  <>
                    <dt className="text-muted">Recipient USDC account rent</dt>
                    <dd className="tabular-nums">{sol(q.ata.rentLamports)} SOL paid by you</dd>
                  </>
                )}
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
                {!q.ata.recipientUsdcAccountExists && (
                  <>
                    <dt className="text-muted">Recipient USDC account rent</dt>
                    <dd className="tabular-nums">{sol(q.ata.rentLamports)} SOL paid by you</dd>
                  </>
                )}
              </>
            )}
          </dl>
          )}
          {!reviewRows && !q.direct && !q.sendAsIs && (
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
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" disabled={busy !== null} onClick={goBack}>
                Back
              </Button>
              <Button loading={busy === "sign"} disabled={busy !== null} onClick={signAndPay}>
                Send
              </Button>
              {opening && <p className="text-sm text-muted" role="status">Opening {opening}. If you stay in the wallet app, switch back to your browser and tap Send again.</p>}
              {directFailed && (
                <button type="button" className="min-h-11 text-sm text-accent underline" onClick={() => { setError(""); setDirectFailed(false); setNeedWallet(true); }}>
                  Use a different wallet
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {payment && !(order?.transaction) && (
        <div className="space-y-2" aria-live="polite">
          {confirmed ? (
            <Notice tone="success">
              {q?.sendAsIs
                ? `Payment confirmed on Solana. Received ${payment.receivedUsdcBaseUnits ? fromBaseUnitsString(payment.receivedUsdcBaseUnits, q.sendAsIs.decimals, q.sendAsIs.decimals) : ""} ${q.sendAsIs.symbol ?? "tokens"}.`
                : `Payment confirmed on Solana. Received ${payment.receivedUsdcBaseUnits ? fromBaseUnitsString(payment.receivedUsdcBaseUnits, 6) : ""} USDC.`}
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
