"use client";

import { ChevronDown, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { AMOUNT_CURRENCY_SYMBOL } from "@/lib/payments/amount-box";

export type PillView = { symbol: string | null; imageUrl: string | null };

function TokenLogo({ symbol, imageUrl }: PillView) {
  return imageUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={imageUrl} alt="" width={24} height={24} className="size-6 shrink-0 rounded-full" />
  ) : (
    <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-border text-xs font-semibold">
      {(symbol ?? "?").slice(0, 1)}
    </span>
  );
}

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
  expanded?: boolean;
  children?: ReactNode;
}) {
  const symbol = AMOUNT_CURRENCY_SYMBOL[currency];
  const pillBody = (
    <>
      <TokenLogo symbol={pill.symbol} imageUrl={pill.imageUrl} />
      <span className="font-semibold">{pill.symbol ?? "Token"}</span>
      {!pillFixed && <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />}
    </>
  );
  const pillClass = "inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-bg px-3 text-sm";
  return (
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
              disabled={!pillEnabled}
              onClick={onPillClick}
              aria-haspopup="dialog"
              aria-expanded={expanded ?? false}
              aria-label={`Pay with ${pill.symbol ?? "token"}. ${pillEnabled ? "Choose a different token" : "Enter an amount first"}`}
              className={`${pillClass} transition-colors enabled:hover:border-primary disabled:cursor-not-allowed disabled:opacity-50`}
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
  );
}
