"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button, Notice } from "@/components/ui";
import { tokenAmountForUsdc } from "@/lib/payments/estimate";
import { rowState } from "@/lib/payments/token-row-state";
import { TOKENS_NOT_SHOWN_NOTE, visibleTokenCount } from "@/features/tokens/visible";

type Fiat = "NGN" | "USD" | "EUR";

type Reason = { code: string; message: string };
type Row = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number;
  spendableBaseUnits: string;
  spendableText: string;
  frozenText: string | null;
  fiatText: string;
  priceUsd: string;
  unsupported: Reason[];
};
type Portfolio = { tokens: Row[]; truncated: boolean; partial: boolean };
type SearchRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number;
  held: boolean;
  spendableBaseUnits: string;
  spendableText: string;
  frozenText: string | null;
  fiatText: string;
  priceUsd: string;
  priceText: string;
  serverReason: string | null;
};
type SearchResponse = { results: SearchRow[]; notice: string | null };
const SEARCH_DEBOUNCE_MS = 350;

/** "AbCd...wXyZ" for display. The full address stays in the title and is what gets copied. */
function shortMint(mint: string): string {
  return mint.length > 12 ? `${mint.slice(0, 4)}...${mint.slice(-4)}` : mint;
}
export type SelectedToken = { mint: string; symbol: string | null; decimals: number | null; priceUsd: string | null };

/**
 * The signed in user's spendable tokens (balance above zero and a reliable CoinGecko value in the
 * chosen currency), plus a search by token name, symbol or address. Tokens that cannot be paid with are
 * shown inactive (aria-disabled, not clickable) with a reason. A token the wallet does not hold, or holds
 * too little of for this payment, is listed with its real balance and value but is never selectable. The full payment check
 * (liquidity, volume, route, price impact, settlement) runs server side when the order is created.
 */
export function TokenSelector({
  currency,
  onSelect,
  owedUsdcBaseUnits,
}: {
  /** The account's preferred currency, read on the server. It is changed only in Settings. */
  currency: Fiat;
  onSelect?: (token: SelectedToken) => void;
  /** USDC base units owed. Used to disable tokens whose balance clearly cannot cover it (an estimate; the server decides). */
  owedUsdcBaseUnits?: string;
}) {
  const [data, setData] = useState<Portfolio | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [mintInput, setMintInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState<SearchResponse | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const [checkNote, setCheckNote] = useState("");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/tokens?currency=${currency}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Portfolio>) : Promise.reject(new Error("failed"))))
      .then((d) => {
        if (!live) return;
        setFailed(false);
        setData(d);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [currency]);

  const needed = useCallback(
    (t: Pick<Row, "decimals" | "priceUsd">): bigint | null => (owedUsdcBaseUnits ? tokenAmountForUsdc(BigInt(owedUsdcBaseUnits), t.priceUsd, t.decimals) : null),
    [owedUsdcBaseUnits],
  );

  // Debounced search with the previous request aborted, so a slow old answer never replaces a new one.
  useEffect(() => {
    const q = mintInput.trim();
    abortRef.current?.abort();
    if (q.length < 2) return;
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
        setSearchFailed(false);
        setSearch(body);
        setSearching(false);
      } catch {
        if (ctl.signal.aborted) return;
        setSearch(null);
        setSearchFailed(true);
        setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [mintInput, currency]);

  const searchActive = mintInput.trim().length >= 2;

  async function copyMint(mint: string) {
    try {
      await navigator.clipboard.writeText(mint);
      setCopied(mint);
    } catch {
      setCopied(null);
    }
  }

  async function choose(t: Pick<Row, "mint" | "symbol" | "decimals" | "priceUsd">) {
    setCheckNote("");
    const amount = needed(t);
    if (amount !== null) {
      try {
        const res = await fetch("/api/tokens/eligibility", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mint: t.mint, amountBaseUnits: amount.toString(), minimumUsdcBaseUnits: owedUsdcBaseUnits }),
        });
        const body = (await res.json().catch(() => ({}))) as { status?: string; reasons?: Reason[]; message?: string };
        if (!res.ok) return setCheckNote(body.message ?? "This token could not be checked right now.");
        if (body.status === "rejected") return setCheckNote(body.reasons?.[0]?.message ?? "This token cannot be used for this payment.");
      } catch {
        return setCheckNote("This token could not be checked right now.");
      }
    }
    setSelected(t.mint);
    onSelect?.({ mint: t.mint, symbol: t.symbol, decimals: t.decimals, priceUsd: t.priceUsd });
  }

  const all = data?.tokens ?? [];
  const shown = visibleTokenCount(all.length, showAll);
  const rows: Row[] = all.slice(0, shown);
  const hidden = all.length - shown;

  const picker = (
    <p className="text-sm text-muted">
      Values shown in {currency}. Change this in <Link href="/app/settings" className="underline">Settings</Link>.
    </p>
  );

  if (failed) return <div className="space-y-3">{picker}<Notice tone="error">Your tokens are unavailable right now. Try again shortly.</Notice></div>;
  if (!data) return <div className="space-y-3">{picker}<p className="text-sm text-muted">Loading your tokens...</p></div>;

  return (
    <div className="space-y-3">
      {picker}
      <p className="text-xs text-muted">
        Balances from your wallet. Values from CoinGecko. Only tokens you can spend and that have a current value are listed.
        {data.truncated ? ` ${TOKENS_NOT_SHOWN_NOTE}` : ""}
        {data.partial ? " Some tokens could not be valued right now and are not listed." : ""}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">No spendable tokens with a current value were found in your wallet. You can search by token address below.</p>
      ) : (
        <ul role="listbox" aria-label="Pay with" className="divide-y divide-border rounded-lg border border-border">
          {rows.map((t) => {
            const need = needed(t);
            const short = need !== null && BigInt(t.spendableBaseUnits) < need;
            const reason = t.unsupported[0]?.message ?? (short ? "Balance is not enough for this payment." : null);
            const disabled = reason !== null;
            return (
              <li key={t.mint} role="option" aria-selected={selected === t.mint} aria-disabled={disabled}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void choose(t)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-surface"
                  aria-pressed={selected === t.mint}
                >
                  <span className="flex items-center gap-3">
                    {t.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={t.imageUrl} alt="" width={28} height={28} className="size-7 rounded-full" />
                    ) : (
                      <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-surface text-xs">
                        {(t.symbol ?? "?").slice(0, 1)}
                      </span>
                    )}
                    <span>
                      <span className="font-semibold">{t.symbol ?? "Unknown"}</span>
                      <span className="ml-2 text-muted">{t.name ?? ""}</span>
                      {reason && <span className="block text-xs text-danger">{reason}</span>}
                      {t.frozenText && <span className="block text-xs text-muted">{t.frozenText} frozen, not spendable</span>}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    <span className="block">
                      {t.spendableText} {t.symbol ?? ""}
                    </span>
                    <span className="block text-muted">{t.fiatText}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <Button type="button" variant="secondary" onClick={() => setShowAll(true)}>
          Show {hidden} more
        </Button>
      )}
      {checkNote && <Notice tone="error">{checkNote}</Notice>}

      <div className="space-y-2">
        <label htmlFor="token-search" className="text-sm font-medium">
          Search by token name, symbol or address
        </label>
        <input
          id="token-search"
          value={mintInput}
          onChange={(e) => setMintInput(e.target.value)}
          placeholder="Name, symbol or token address"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          className="min-h-11 w-full rounded-lg border border-border bg-bg px-3 text-sm"
        />
      </div>
      {searchActive && searching && <p className="text-sm text-muted">Searching...</p>}
      {searchActive && searchFailed && <Notice tone="error">The search is unavailable right now. Try again shortly.</Notice>}
      {searchActive && search && !searching && search.results.length === 0 && (
        <Notice tone="info">{search.notice ?? "No matching tokens were found."}</Notice>
      )}
      {searchActive && search && search.results.length > 0 && (
        <ul role="listbox" aria-label="Search results" className="divide-y divide-border rounded-lg border border-border">
          {search.results.map((t) => {
            const state = rowState(t, owedUsdcBaseUnits);
            const active = state.selectable;
            const reason = state.reason;
            return (
              <li key={t.mint} role="option" aria-selected={selected === t.mint} aria-disabled={!active} className="px-3 py-2 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    disabled={!active}
                    aria-disabled={!active}
                    onClick={active ? () => void choose(t) : undefined}
                    aria-pressed={selected === t.mint}
                    className={`flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left ${active ? "aria-pressed:bg-surface" : "cursor-default opacity-60"}`}
                  >
                    {t.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={t.imageUrl} alt="" width={28} height={28} className="size-7 shrink-0 rounded-full" />
                    ) : (
                      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-xs">
                        {(t.symbol ?? "?").slice(0, 1)}
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="font-semibold">{t.symbol ?? "Unknown"}</span>
                      <span className="ml-2 break-words text-muted">{t.name ?? ""}</span>
                      <span className="block text-xs text-muted">Price {t.priceText}</span>
                      {reason && <span className="block text-xs text-danger">{reason}</span>}
                      {t.frozenText && <span className="block text-xs text-muted">{t.frozenText} frozen, not spendable</span>}
                    </span>
                  </button>
                  <span className={`shrink-0 text-right tabular-nums ${active ? "" : "opacity-60"}`}>
                    <span className="block">
                      {t.spendableText} {t.symbol ?? ""}
                    </span>
                    <span className="block text-muted">{t.fiatText}</span>
                  </span>
                </div>
                <button type="button" onClick={() => void copyMint(t.mint)} title={t.mint} aria-label={`Copy token address ${t.mint}`} className="mt-1 min-h-8 font-mono text-xs text-muted underline">
                  {shortMint(t.mint)} {copied === t.mint ? "(copied)" : "(copy)"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
