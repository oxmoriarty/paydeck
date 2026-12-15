"use client";

import { DataAttribution } from "@/components/data-attribution";
import { ChevronRight, Eye, EyeOff, FilePlus2, ScanLine, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Avatar, CopyAddress } from "@/features/shell/app-shell";
import { shortAddress } from "@/features/shell/nav";
import { NavIcon } from "@/features/shell/nav-icon";
import { useLocalFlag } from "@/features/shell/use-local-flag";
import { QrScanner } from "@/features/scanner/qr-scanner";
import { TokenLogo } from "@/features/tokens/token-logo";
import { usePortfolio } from "@/features/tokens/use-portfolio";
import { portfolioTotal } from "./total";

export const BALANCE_HIDDEN_KEY = "paydeck.balance.hidden";
export const TOP_TOKENS = 5;
const MASK = "\u2022\u2022\u2022\u2022\u2022\u2022";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

type Currency = "NGN" | "USD" | "EUR";
type Action = { key: string; label: string; icon: ReactNode; href?: string; primary?: boolean };

function actionsFor({ merchant, deposit }: { merchant: boolean; deposit: boolean }): Action[] {
  const icon = (c: LucideIcon) => {
    const I = c;
    return <I className="size-5" aria-hidden strokeWidth={1.75} />;
  };
  return [
    { key: "pay", label: "Pay", href: "/app/pay", icon: <NavIcon name="pay" />, primary: true },
    { key: "receive", label: "Receive", href: "/app/receive", icon: <NavIcon name="receive" /> },
    { key: "scan", label: "Scan", icon: icon(ScanLine) },
    // Always a fourth action: Deposit when it is shown today, otherwise Invoice for merchants and Activity for personal accounts.
    deposit
      ? { key: "deposit", label: "Deposit", href: "/app/deposit", icon: <NavIcon name="deposit" /> }
      : merchant
        ? { key: "invoice", label: "Invoice", href: "/app/invoices", icon: icon(FilePlus2) }
        : { key: "activity", label: "Activity", href: "/app/activity", icon: <NavIcon name="activity" /> },
  ];
}

function pillClass(primary?: boolean) {
  return `inline-flex min-h-11 items-center justify-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors ${FOCUS} ${primary ? "border-transparent bg-primary text-primary-text hover:bg-[#c8ff5c]" : "border-white/10 bg-white/[0.07] text-fg hover:bg-white/[0.14]"}`;
}

function circleClass() {
  return `flex size-14 items-center justify-center rounded-full border border-border bg-surface text-fg transition-colors hover:bg-[#222226] ${FOCUS}`;
}

function ScanTrigger({ variant, label, icon }: { variant: "pill" | "circle"; label: string; icon: ReactNode }) {
  return (
    <QrScanner
      authenticated
      sheet
      renderTrigger={(open) =>
        variant === "pill" ? (
          <button type="button" onClick={open} className={`${pillClass()} w-full`}>
            {icon}
            {label}
          </button>
        ) : (
          <button type="button" onClick={open} className="flex min-h-11 flex-col items-center gap-2 text-xs font-medium">
            <span className={circleClass()}>{icon}</span>
            {label}
          </button>
        )
      }
    />
  );
}

/**
 * The balance card, the action buttons and the Tokens card. Both cards read one portfolio load on the client
 * (the same /api/tokens data the Pay token list uses), so the page itself never waits for the price provider.
 */
export function HomeTop({
  currency,
  username,
  address,
  merchant,
  deposit,
  receivedText,
  children,
}: {
  currency: Currency;
  username: string;
  address: string;
  merchant: boolean;
  deposit: boolean;
  /** Server computed line, for example "Received 12.00 USDC". */
  receivedText: string;
  /** Rendered between the balance card and the Tokens card (the merchant link cards). */
  children?: ReactNode;
}) {
  const portfolio = usePortfolio(currency);
  const [hidden, setHidden] = useLocalFlag(BALANCE_HIDDEN_KEY);
  const actions = actionsFor({ merchant, deposit });
  const rows = portfolio.data?.tokens ?? [];
  const total = portfolio.data ? portfolioTotal(rows, currency) : null;
  const loading = !portfolio.data && !portfolio.failed;
  const failed = portfolio.failed || (portfolio.data !== null && total === null);
  const show = (text: string) => (hidden ? MASK : text);
  const top = rows.slice(0, TOP_TOKENS);

  return (
    <>
      <section aria-label="Balance" className="balance-hero rounded-2xl border border-border p-5 md:p-6">
        <div className="mb-5 flex items-center gap-3 md:hidden">
          <Avatar username={username} />
          <Link href="/app/settings" className={`min-h-11 flex-1 content-center rounded-lg text-sm leading-tight ${FOCUS}`}>
            <span className="block font-medium">@{username}</span>
            <span className="block text-xs tabular-nums text-muted">{shortAddress(address)}</span>
          </Link>
          <CopyAddress address={address} />
        </div>
        <p className="text-xs font-medium uppercase tracking-widest text-muted">Balance</p>
        <div className="mt-2 flex min-h-12 items-center gap-2">
          {loading ? (
            <span role="status" aria-label="Loading balance" className="h-10 w-48 animate-pulse rounded-lg bg-white/10" />
          ) : failed ? (
            <p className="text-4xl font-semibold md:text-5xl" aria-label="Balance unavailable">
              -
            </p>
          ) : (
            <p className="truncate text-4xl font-semibold tabular-nums md:text-5xl">{show(total ?? "")}</p>
          )}
          <button
            type="button"
            onClick={() => setHidden(!hidden)}
            aria-pressed={hidden}
            aria-label={hidden ? "Show balance" : "Hide balance"}
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:text-fg ${FOCUS}`}
          >
            {hidden ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
          </button>
        </div>
        {failed ? (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            Couldn&apos;t load balance
            <button type="button" onClick={portfolio.retry} className={`min-h-11 rounded-lg font-semibold text-primary underline ${FOCUS}`}>
              Retry
            </button>
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted">{show(receivedText)}</p>
        )}
        <div className="mt-6 hidden grid-cols-4 gap-3 md:grid">
          {actions.map((a) =>
            a.href ? (
              <Link key={a.key} href={a.href} className={pillClass(a.primary)}>
                {a.icon}
                {a.label}
              </Link>
            ) : (
              <ScanTrigger key={a.key} variant="pill" label={a.label} icon={a.icon} />
            ),
          )}
        </div>
      </section>

      <div className="grid grid-cols-4 gap-2 md:hidden" aria-label="Actions" role="group">
        {actions.map((a) =>
          a.href ? (
            <Link key={a.key} href={a.href} className="flex min-h-11 flex-col items-center gap-2 text-xs font-medium">
              <span className={circleClass()}>{a.icon}</span>
              {a.label}
            </Link>
          ) : (
            <ScanTrigger key={a.key} variant="circle" label={a.label} icon={a.icon} />
          ),
        )}
      </div>

      {children}

      <section aria-label="Tokens" className="rounded-2xl border border-border bg-surface p-5">
        <Link href="/app/tokens" className={`inline-flex min-h-11 items-center gap-1 rounded-lg text-lg font-semibold ${FOCUS}`}>
          Tokens
          <ChevronRight className="size-5 text-muted" aria-hidden />
        </Link>
        {portfolio.data && !failed && <p className="-mt-1 text-sm tabular-nums text-muted">{show(total ?? "")}</p>}
        {loading && (
          <ul className="mt-3 space-y-3" role="status" aria-label="Loading tokens">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="size-10 animate-pulse rounded-full bg-white/10" />
                <span className="h-4 w-32 animate-pulse rounded bg-white/10" />
              </li>
            ))}
          </ul>
        )}
        {failed && (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            Couldn&apos;t load tokens
            <button type="button" onClick={portfolio.retry} className={`min-h-11 rounded-lg font-semibold text-primary underline ${FOCUS}`}>
              Retry
            </button>
          </p>
        )}
        {portfolio.data && !failed && top.length === 0 && (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            No tokens yet.
            <Link href="/app/receive" className={`inline-flex min-h-11 items-center rounded-lg font-semibold text-primary underline ${FOCUS}`}>
              Receive
            </Link>
          </p>
        )}
        {top.length > 0 && !failed && (
          <ul className="mt-2 divide-y divide-border">
            {top.map((t) => (
              <li key={`${t.mint}-${t.native ? "native" : "token"}`} className="flex min-h-14 items-center gap-3 py-2">
                <TokenLogo symbol={t.symbol} imageUrl={t.imageUrl} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{t.symbol ?? "Unknown"}</span>
                  <span className="block truncate text-xs text-muted">{t.name ?? ""}</span>
                </span>
                <span className="shrink-0 text-right text-sm tabular-nums">
                  <span className="block font-medium">{show(t.fiatText)}</span>
                  <span className="block text-xs text-muted">{show(`${t.spendableText} ${t.symbol ?? ""}`.trim())}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <DataAttribution className="mt-2" />
      </section>
    </>
  );
}
