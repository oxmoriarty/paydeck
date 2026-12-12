"use client";

import { ChevronDown, Wallet } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { TokenLogo } from "@/features/tokens/token-logo";
import { AMOUNT_CURRENCY_SYMBOL, AMOUNT_HINT_MS, ENTER_AMOUNT_FIRST } from "@/lib/payments/amount-box";

export type PillView = { symbol: string | null; imageUrl: string | null };

/**
 * One box for the amount and the token: amount on the left, token pill on the right, the selected
 * token's wallet balance under the pill. The amount is editable (normal Pay, in the saved currency)
 * or a fixed read only value (invoices). The pill is a button that opens the token modal, or a plain
 * fixed label for a guest, who can only pay in USDC.
 */
export function AmountBox({
  amount,
  fixedAmount,
  currency = "USD",
  onAmountChange,
  pill,
  pillEnabled,
  pillFixed = false,
  balanceText,
  onPillClick,
  hintOnPress = false,
  expanded,
  children,
}: {
  /** Editable value, or the fixed read only text for an invoice. */
  amount: string;
  fixedAmount?: { label: string };
  currency?: keyof typeof AMOUNT_CURRENCY_SYMBOL;
  onAmountChange?: (value: string) => void;
  pill: PillView;
  pillEnabled: boolean;
  /** Guest: the pill shows USDC and is not a button. */
  pillFixed?: boolean;
  /** Comma grouped wallet balance of the selected token, or null while unknown. */
  balanceText: string | null;
  onPillClick?: () => void;
  /** True while there is no valid amount above zero (editable amount only): a press shows "Enter an amount first." */
  hintOnPress?: boolean;
  expanded?: boolean;
  children?: ReactNode;
}) {
  const [hint, setHint] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hintTimer.current) clearTimeout(hintTimer.current);
    },
    [],
  );
  function showHint() {
    if (hintTimer.current) clearTimeout(hintTimer.current);
    setHint(true);
    hintTimer.current = setTimeout(() => setHint(false), AMOUNT_HINT_MS);
    document.getElementById("amount-input")?.focus();
  }
  function pressPill() {
    if (pillEnabled) onPillClick?.();
    else if (hintOnPress) showHint();
  }
  const symbol = AMOUNT_CURRENCY_SYMBOL[currency];
  const pillBody = (
    <>
      <TokenLogo symbol={pill.symbol} imageUrl={pill.imageUrl} size={24} />
      <span className="font-semibold">{pill.symbol ?? "Token"}</span>
      {!pillFixed && <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />}
    </>
  );
  const pillClass = "inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-bg px-3 text-sm";
  return (
    <div>
    <section aria-labelledby="amount-box-title" className="rounded-2xl border border-border bg-bg p-4">
      <h2 id="amount-box-title" className="text-sm font-medium text-muted">
        Amount
      </h2>
      <div className="mt-2 flex items-center gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {fixedAmount ? (
            <p className="min-h-11 flex-1 break-all py-2 text-2xl font-semibold tabular-nums" aria-label={fixedAmount.label}>
              {amount}
            </p>
          ) : (
            <>
              <span aria-hidden className="text-2xl font-semibold text-muted">
                {symbol}
              </span>
              <input
                id="amount-input"
                aria-label={`Amount in ${currency} (${symbol})`}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={amount}
                onChange={(e) => onAmountChange?.(e.target.value)}
                className="min-h-11 w-full min-w-0 bg-transparent text-2xl font-semibold tabular-nums outline-none placeholder:text-muted"
              />
            </>
          )}
        </div>
        <div aria-hidden className="h-10 w-px shrink-0 bg-border" />
        <div className="flex shrink-0 flex-col items-end gap-1">
          {pillFixed ? (
            <span className={pillClass} aria-label={`Paying with ${pill.symbol ?? "token"}`}>
              {pillBody}
            </span>
          ) : (
            <button
              type="button"
              aria-disabled={!pillEnabled}
              onClick={pressPill}
              aria-haspopup="dialog"
              aria-expanded={pillEnabled ? (expanded ?? false) : false}
              aria-label={`Pay with ${pill.symbol ?? "token"}. ${pillEnabled ? "Choose a different token" : "Enter an amount first"}`}
              className={`${pillClass} transition-colors ${pillEnabled ? "hover:border-primary" : "cursor-not-allowed opacity-50"}`}
            >
              {pillBody}
            </button>
          )}
          {balanceText !== null && (
            <p className="flex items-center gap-1 text-xs text-muted" aria-label={`Wallet balance ${balanceText} ${pill.symbol ?? ""}`}>
              <Wallet className="size-3.5" aria-hidden />
              <span className="tabular-nums">{balanceText}</span>
            </p>
          )}
        </div>
      </div>
      {children}
    </section>
    <p aria-live="polite" className="mt-2 min-h-5 text-sm text-muted">
      {hint ? ENTER_AMOUNT_FIRST : ""}
    </p>
    </div>
  );
}
