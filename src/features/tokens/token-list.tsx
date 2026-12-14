"use client";

import { ArrowDown, ArrowLeft, ArrowUp, Eye, EyeOff, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { BALANCE_HIDDEN_KEY } from "@/features/home/home-top";
import { portfolioTotal } from "@/features/home/total";
import { useLocalFlag } from "@/features/shell/use-local-flag";
import { changeView, filterTokens, weightedChange, wantsOtherTokens, type ChangeView } from "@/features/tokens/list-logic";
import { TokenLogo } from "@/features/tokens/token-logo";
import { TokenPageLink } from "@/features/tokens/token-page-link";
import { PORTFOLIO_ERROR_TEXT, usePortfolio, type Row } from "@/features/tokens/use-portfolio";
import { isActiveRow, payTokenHref } from "@/lib/payments/preselect";
import { TOKENS_NOT_SHOWN_NOTE, visibleTokenCount } from "@/features/tokens/visible";

type Currency = "NGN" | "USD" | "EUR";
type OtherRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  coingeckoId: string | null;
  native?: boolean;
  priceText: string;
};
type SearchResponse = { results: OtherRow[]; notice: string | null };

const MASK = "\u2022\u2022\u2022\u2022\u2022\u2022";
const SEARCH_DEBOUNCE_MS = 350;
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const PILL = `inline-flex min-h-11 items-center justify-center rounded-full border px-5 text-sm font-semibold transition-colors ${FOCUS}`;

const PAY_BUTTON = `inline-flex min-h-11 min-w-16 items-center justify-center rounded-full border border-transparent bg-primary px-4 text-sm font-semibold text-primary-text hover:bg-[#c8ff5c] ${FOCUS}`;

function shortMint(mint: string): string {
  return mint.length > 12 ? `${mint.slice(0, 4)}...${mint.slice(-4)}` : mint;
}

/** The 24 hour change with an arrow and spoken text. Green up, red down, muted at zero. Nothing when CoinGecko sent none. */
function Change({ view, className = "" }: { view: ChangeView | null; className?: string }) {
  if (!view) return null;
  const color = view.direction === "up" ? "text-emerald-400" : view.direction === "down" ? "text-danger" : "text-muted";
  return (
    <span className={`inline-flex items-center gap-0.5 tabular-nums ${color} ${className}`}>
      {view.direction === "up" && <ArrowUp className="size-3" aria-hidden />}
      {view.direction === "down" && <ArrowDown className="size-3" aria-hidden />}
      <span aria-hidden>{view.text}</span>
      <span className="sr-only">{view.label}</span>
    </span>
  );
}

function Name({ t }: { t: Row }) {
  return (
    <span className="min-w-0">
      <span className="block truncate text-sm font-semibold">{t.name ?? t.symbol ?? "Unknown"}</span>
      <span className="block truncate text-xs text-muted">{t.symbol ?? ""}</span>
      {t.frozenText && <span className="block text-xs text-muted">{t.frozenText} frozen, not spendable</span>}
    </span>
  );
}

/**
 * The full token page: total value with its 24 hour change, a search over the listed tokens, and the ranked list.
 * Tokens, prices and the 24 hour change come from CoinGecko through /api/tokens, balances from Solana RPC.
 * A table from 768px, a list below it.
 */
export function TokenList({ currency, deposit }: { currency: Currency; deposit: boolean }) {
  const portfolio = usePortfolio(currency);
  const [hidden, setHidden] = useLocalFlag(BALANCE_HIDDEN_KEY);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [searching, setSearching] = useState(false);
  const [other, setOther] = useState<SearchResponse | null>(null);
  const [otherFailed, setOtherFailed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  // Phones: the row whose Pay button is showing. Tapping another row moves it, tapping the same row hides it.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const all = useMemo(() => portfolio.data?.tokens ?? [], [portfolio.data]);
  const q = query.trim();
  const matches = useMemo(() => filterTokens(all, q), [all, q]);
  const rows = q ? matches : matches.slice(0, visibleTokenCount(matches.length, showAll));
  const hiddenCount = matches.length - rows.length;
  const ready = portfolio.data !== null && !portfolio.failed;
  const wantOther = ready && wantsOtherTokens(matches.length, q);
  const show = (text: string) => (hidden ? MASK : text);
  const total = ready ? portfolioTotal(all, currency) : null;
  const totalChange = ready && total !== null ? changeView(weightedChange(all)) : null;

  // CoinGecko search for tokens outside the list, only when nothing listed matches. The previous request is aborted.
  useEffect(() => {
    abortRef.current?.abort();
    if (!wantOther) return;
    const ctl = new AbortController();
    abortRef.current = ctl;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch("/api/tokens/search", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: q, currency }),
          signal: ctl.signal,
        });
        if (!res.ok) throw new Error("failed");
        const body = (await res.json()) as SearchResponse;
        if (ctl.signal.aborted) return;
        setOtherFailed(false);
        setOther(body);
        setSearching(false);
      } catch {
        if (ctl.signal.aborted) return;
        setOther(null);
        setOtherFailed(true);
        setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [wantOther, q, currency]);

  async function copyMint(mint: string) {
    try {
      await navigator.clipboard.writeText(mint);
      setCopied(mint);
    } catch {
      setCopied(null);
    }
  }

  const key = (t: { mint: string; native?: boolean }) => `${t.mint}:${t.native ? "native" : "token"}`;
  const loading = !portfolio.data && !portfolio.failed;

  const searchField = (
    <div className="relative w-full md:max-w-xs">
      <label htmlFor="token-list-search" className="sr-only">
        Search your tokens
      </label>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input
        id="token-list-search"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search your tokens"
        maxLength={64}
        autoComplete="off"
        spellCheck={false}
        className={`min-h-11 w-full rounded-full border border-border bg-bg pl-9 pr-4 text-sm placeholder:text-muted ${FOCUS}`}
      />
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center md:hidden">
        <Link href="/app" aria-label="Back to Home" className={`-ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface ${FOCUS}`}>
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <p className="flex-1 text-center text-base font-semibold">Tokens</p>
        <span className="size-11" aria-hidden />
      </div>

      <section aria-label="Total value" className="balance-hero flex flex-col gap-4 rounded-2xl border border-border p-5 md:flex-row md:items-center md:justify-between md:p-6">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-widest text-muted">Total value</p>
          <div className="mt-2 flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1">
            {loading ? (
              <span role="status" aria-label="Loading total value" className="h-9 w-44 animate-pulse rounded-lg bg-white/10" />
            ) : portfolio.failed || total === null ? (
              <p className="text-3xl font-semibold md:text-4xl" aria-label="Total value unavailable">
                -
              </p>
            ) : (
              <>
                <p className="truncate text-3xl font-semibold tabular-nums md:text-4xl">{show(total)}</p>
                <Change view={totalChange} className="text-sm font-medium" />
              </>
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
        </div>
        <div className="hidden items-center gap-2 md:flex" role="group" aria-label="Actions">
          <Link href="/app/pay" className={`${PILL} border-transparent bg-primary text-primary-text hover:bg-[#c8ff5c]`}>
            Pay
          </Link>
          <Link href="/app/receive" className={`${PILL} border-white/10 bg-white/[0.07] text-fg hover:bg-white/[0.14]`}>
            Receive
          </Link>
          {deposit && (
            <Link href="/app/deposit" className={`${PILL} border-white/10 bg-white/[0.07] text-fg hover:bg-white/[0.14]`}>
              Deposit
            </Link>
          )}
        </div>
      </section>

      <section aria-label="Your tokens" className="rounded-2xl border border-border bg-surface p-4 md:p-5">
        {searchField}

        {portfolio.failed && (
          <div className="mt-4 space-y-3">
            <p role="alert" className="text-sm text-danger">
              {PORTFOLIO_ERROR_TEXT[portfolio.reason ?? "unknown"]}
            </p>
            <button type="button" onClick={portfolio.retry} className={`min-h-11 rounded-full border border-white/10 bg-white/[0.07] px-5 text-sm font-semibold hover:bg-white/[0.14] ${FOCUS}`}>
              Try again
            </button>
          </div>
        )}

        {loading && (
          <ul className="mt-4 space-y-3" role="status" aria-label="Loading tokens">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="flex min-h-14 items-center gap-3">
                <span className="size-7 animate-pulse rounded-full bg-white/10" />
                <span className="h-4 w-32 animate-pulse rounded bg-white/10" />
              </li>
            ))}
          </ul>
        )}

        {ready && all.length === 0 && (
          <p className="mt-4 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            No tokens yet.
            <Link href="/app/receive" className={`inline-flex min-h-11 items-center rounded-lg font-semibold text-primary underline ${FOCUS}`}>
              Receive
            </Link>
          </p>
        )}

        {ready && rows.length > 0 && (
          <>
            <table className="mt-4 hidden w-full text-sm md:table">
              <caption className="sr-only">Your tokens</caption>
              <thead>
                <tr className="border-b border-border text-left text-xs font-medium text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Name
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Price / 24h
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Balance
                  </th>
                  <th scope="col" className="w-24 py-2 pl-3 text-right font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((t) => (
                  <tr key={key(t)} className="group h-16">
                    <td className="py-2 pr-3">
                      <span className="flex items-center gap-3">
                        <TokenLogo symbol={t.symbol} imageUrl={t.imageUrl} />
                        <Name t={t} />
                      </span>
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      <span className="block">{t.priceText ?? ""}</span>
                      <Change view={changeView(t.change24hPct)} className="text-xs" />
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      <span className="block font-medium">{show(t.fiatText)}</span>
                      <span className="block text-xs text-muted">{show(`${t.spendableText} ${t.symbol ?? ""}`.trim())}</span>
                    </td>
                    <td className="py-2 pl-3 text-right">
                      {isActiveRow(t) && (
                        // Hidden until the row is hovered or focused, and always shown where there is no hover (touch). Stays in the tab order and the accessibility tree.
                        <Link
                          href={payTokenHref(t.mint)}
                          aria-label={`Pay with ${t.symbol ?? t.name ?? "this token"}`}
                          className={`${PAY_BUTTON} opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100`}
                        >
                          Pay
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="mt-3 divide-y divide-border md:hidden" aria-label="Your tokens">
              {rows.map((t) => {
                const active = isActiveRow(t);
                const open = active && openRow === key(t);
                const body = (
                  <>
                    <TokenLogo symbol={t.symbol} imageUrl={t.imageUrl} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{t.name ?? t.symbol ?? "Unknown"}</span>
                      <span className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-muted">
                        <span>{t.priceText ?? ""}</span>
                        <Change view={changeView(t.change24hPct)} />
                      </span>
                      {t.frozenText && <span className="block text-xs text-muted">{t.frozenText} frozen, not spendable</span>}
                    </span>
                    <span className="shrink-0 text-right text-sm tabular-nums">
                      <span className="block font-medium">{show(t.fiatText)}</span>
                      <span className="block text-xs text-muted">{show(`${t.spendableText} ${t.symbol ?? ""}`.trim())}</span>
                    </span>
                  </>
                );
                return (
                  <li key={key(t)} className="py-2">
                    {active ? (
                      <button type="button" aria-expanded={open} onClick={() => setOpenRow(open ? null : key(t))} className={`flex min-h-16 w-full items-center gap-3 rounded-lg text-left ${FOCUS}`}>
                        {body}
                      </button>
                    ) : (
                      <div className="flex min-h-16 items-center gap-3">{body}</div>
                    )}
                    {open && (
                      <div className="mt-2 flex justify-end">
                        <Link href={payTokenHref(t.mint)} aria-label={`Pay with ${t.symbol ?? t.name ?? "this token"}`} className={PAY_BUTTON}>
                          Pay
                        </Link>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {ready && hiddenCount > 0 && (
          <button type="button" onClick={() => setShowAll(true)} className={`mt-3 min-h-11 rounded-full border border-white/10 bg-white/[0.07] px-5 text-sm font-semibold hover:bg-white/[0.14] ${FOCUS}`}>
            Show {hiddenCount} more
          </button>
        )}

        {ready && portfolio.data && (portfolio.data.truncated || portfolio.data.partial) && (
          <p className="mt-3 text-xs text-muted">
            {portfolio.data.truncated ? TOKENS_NOT_SHOWN_NOTE : ""}
            {portfolio.data.partial ? " Some tokens could not be valued right now and are not listed." : ""}
          </p>
        )}

        {wantOther && (
          <div className="mt-4 space-y-2" aria-live="polite">
            <p className="text-xs font-medium uppercase tracking-widest text-muted">Other tokens</p>
            {searching && <p className="text-sm text-muted">Searching...</p>}
            {otherFailed && <p className="text-sm text-danger">The search is unavailable right now. Try again shortly.</p>}
            {other && !searching && other.results.length === 0 && <p className="text-sm text-muted">{other.notice ?? "No matching tokens were found."}</p>}
            {other && other.results.length > 0 && (
              <ul aria-label="Other tokens" className="divide-y divide-border">
                {other.results.map((t) => (
                  <li key={key(t)} className="py-2 text-sm">
                    <div aria-disabled="true" className="flex min-h-11 items-center gap-3 opacity-70">
                      <TokenLogo symbol={t.symbol} imageUrl={t.imageUrl} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{t.name ?? t.symbol ?? "Unknown"}</span>
                        <span className="block truncate text-xs text-muted">{t.symbol ?? ""}</span>
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted">{t.priceText}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => void copyMint(t.mint)} title={t.mint} aria-label={`Copy token address ${t.mint}`} className={`min-h-11 font-mono text-xs text-muted underline ${FOCUS}`}>
                        {shortMint(t.mint)} {copied === t.mint ? "(copied)" : "(copy)"}
                      </button>
                      <TokenPageLink coingeckoId={t.coingeckoId} mint={t.mint} symbol={t.symbol} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
