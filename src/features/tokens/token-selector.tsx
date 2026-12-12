"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { tokenAmountForUsdc } from "@/lib/payments/estimate";
import { TOKENS_NOT_SHOWN_NOTE, visibleTokenCount } from "@/features/tokens/visible";

type Fiat = "NGN" | "USD" | "EUR";
const CURRENCIES: Fiat[] = ["NGN", "USD", "EUR"];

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
/** Present only on a devnet test deployment: the wallet's USDC as a direct transfer (no price, no CoinGecko, no Jupiter). */
type DirectUsdc = { mint: string; decimals: number; spendableBaseUnits: string; spendableText: string; frozenText: string | null };
type Portfolio = { tokens: Row[]; truncated: boolean; partial: boolean; directUsdc?: DirectUsdc };
type SearchResult = {
  outcome: string;
  selectable: boolean;
  inPortfolio: boolean;
  reasons: Reason[];
  token: Row | null;
  identity: { symbol: string | null; name: string | null } | null;
  frozenText: string | null;
};
export type SelectedToken = { mint: string; symbol: string | null; decimals: number | null; priceUsd: string | null };

const OUTCOME_TEXT: Record<string, string> = {
  invalid_address: "That is not a valid Solana address.",
  mint_not_found: "No token exists at this address.",
  not_a_mint: "This address is not a token.",
  unsupported: "This token is not supported for payments.",
  not_indexed: "CoinGecko has no market data for this token, so it cannot be used.",
  not_held: "Your wallet does not hold this token, so you cannot pay with it.",
  frozen_only: "Your balance of this token is frozen and cannot be spent.",
  valuation_unavailable: "A reliable value for this token is not available right now.",
};

/**
 * The signed in user's spendable tokens (balance above zero and a reliable CoinGecko value in the
 * chosen currency), plus a mint address search. Tokens that can never be paid with are shown disabled
 * with a reason. A token the wallet does not hold is never selectable. The full payment check
 * (liquidity, volume, route, price impact, settlement) runs server side when the order is created.
 */
export function TokenSelector({
  onSelect,
  owedUsdcBaseUnits,
}: {
  onSelect?: (token: SelectedToken) => void;
  /** USDC base units owed. Used to disable tokens whose balance clearly cannot cover it (an estimate; the server decides). */
  owedUsdcBaseUnits?: string;
}) {
  const [currency, setCurrency] = useState<Fiat | "">("");
  const [data, setData] = useState<Portfolio | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [mintInput, setMintInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState<SearchResult | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const [checkNote, setCheckNote] = useState("");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    // The account's preferred currency is the source of truth (stored in the database, not the browser).
    let live = true;
    fetch("/api/account/preferences", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ currency?: string }>) : Promise.reject(new Error("failed"))))
      .then((d) => {
        if (live && d.currency && (CURRENCIES as string[]).includes(d.currency)) setCurrency(d.currency as Fiat);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!currency) return;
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

  const chooseCurrency = (value: string) => {
    if (!(CURRENCIES as string[]).includes(value)) return;
    void fetch("/api/account/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currency: value }),
    }).catch(() => undefined);
    setData(null);
    setFailed(false);
    setSearch(null);
    setSelected(null);
    setShowAll(false);
    setCurrency(value as Fiat);
  };

  const needed = useCallback(
    (t: Row): bigint | null => (owedUsdcBaseUnits ? tokenAmountForUsdc(BigInt(owedUsdcBaseUnits), t.priceUsd, t.decimals) : null),
    [owedUsdcBaseUnits],
  );

  async function runSearch() {
    if (!currency) return;
    setSearching(true);
    setSearch(null);
    setSearchFailed(false);
    try {
      const res = await fetch("/api/tokens/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mint: mintInput.trim(), currency }),
      });
      if (!res.ok) throw new Error("failed");
      setSearch((await res.json()) as SearchResult);
    } catch {
      setSearchFailed(true);
    } finally {
      setSearching(false);
    }
  }

  async function choose(t: Row) {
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

  // Dedupe: a searched token already in the portfolio is not listed twice.
  const all = data?.tokens ?? [];
  const shown = visibleTokenCount(all.length, showAll);
  const rows: Row[] = all.slice(0, shown);
  // A searched token is always shown, even when it ranks below the visible rows.
  const found = search?.selectable && search.token ? search.token : null;
  if (found && !rows.some((r) => r.mint === found.mint)) rows.push(found);
  const hidden = all.length - shown;

  const picker = (
    <div className="space-y-1.5">
      <label htmlFor="pref-currency" className="text-sm font-medium">
        Show values in
      </label>
      <select id="pref-currency" className="min-h-11 w-full rounded-lg border border-border bg-bg px-2 text-sm" value={currency} onChange={(e) => chooseCurrency(e.target.value)}>
        <option value="">Choose a currency</option>
        {CURRENCIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </div>
  );

  if (!currency) return <div className="space-y-3">{picker}</div>;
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
      {data.directUsdc && (
        <ul role="listbox" aria-label="Pay with USDC (devnet test)" className="divide-y divide-border rounded-lg border border-border">
          <li role="option" aria-selected={selected === data.directUsdc.mint}>
            <button
              type="button"
              onClick={() => {
                const d = data.directUsdc!;
                setCheckNote("");
                setSelected(d.mint);
                onSelect?.({ mint: d.mint, symbol: "USDC", decimals: d.decimals, priceUsd: null });
              }}
              className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm aria-pressed:bg-surface"
              aria-pressed={selected === data.directUsdc.mint}
            >
              <span>
                <span className="font-semibold">USDC</span>
                <span className="ml-2 text-muted">Devnet test, direct transfer</span>
              </span>
              <span className="tabular-nums">{data.directUsdc.spendableText} USDC</span>
            </button>
          </li>
        </ul>
      )}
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

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
      >
        <label htmlFor="mint-search" className="text-sm font-medium">
          Search by token address
        </label>
        <div className="flex gap-2">
          <input
            id="mint-search"
            value={mintInput}
            onChange={(e) => setMintInput(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="min-h-11 w-full rounded-lg border border-border bg-bg px-3 text-sm"
          />
          <Button type="submit" loading={searching} disabled={mintInput.trim() === ""}>
            Search
          </Button>
        </div>
      </form>
      {searchFailed && <Notice tone="error">The search is unavailable right now. Try again shortly.</Notice>}
      {search && !search.selectable && (
        <Notice tone="info">
          {search.identity?.symbol ? `${search.identity.symbol}: ` : ""}
          {OUTCOME_TEXT[search.outcome] ?? search.reasons[0]?.message ?? "This token cannot be used."}
        </Notice>
      )}
      {search?.selectable && search.inPortfolio && <p className="text-sm text-muted">This token is in your list.</p>}
    </div>
  );
}
