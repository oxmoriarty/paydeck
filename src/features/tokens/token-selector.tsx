"use client";

import { useEffect, useState } from "react";
import { Notice } from "@/components/ui";

type TokenRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  priceUsd: string | null;
  status: "eligible" | "eligible_with_warning" | "pending_route" | "rejected";
  reasons: { code: string; message: string }[];
  warnings: string[];
};

type Payload = {
  unavailable: boolean;
  freshness: { fetchedAt: string | null; ageSeconds: number | null };
  tokens: TokenRow[];
};

/** Lists CoinGecko sourced tokens. Rejected tokens are shown disabled with a short reason. */
export function TokenSelector({ onSelect }: { onSelect?: (token: { mint: string; symbol: string | null; decimals: number | null; priceUsd: string | null }) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/tokens", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Payload>) : Promise.reject(new Error("failed"))))
      .then((d) => live && setData(d))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  if (failed || data?.unavailable) return <Notice tone="error">Token data is unavailable right now. Try again shortly.</Notice>;
  if (!data) return <p className="text-sm text-muted">Loading tokens...</p>;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        Market data from CoinGecko
        {data.freshness.ageSeconds !== null ? `, updated ${data.freshness.ageSeconds}s ago` : ""}. Route checks run when you enter an amount.
      </p>
      <ul role="listbox" aria-label="Pay with" className="divide-y divide-border rounded-lg border border-border">
        {data.tokens.map((t) => {
          const disabled = t.status === "rejected";
          return (
            <li key={t.mint} role="option" aria-selected={selected === t.mint} aria-disabled={disabled}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setSelected(t.mint);
                  onSelect?.({ mint: t.mint, symbol: t.symbol, decimals: t.decimals, priceUsd: t.priceUsd });
                }}
                className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-surface"
                aria-pressed={selected === t.mint}
              >
                <span>
                  <span className="font-semibold">{t.symbol ?? "Unknown"}</span>
                  <span className="ml-2 text-muted">{t.name ?? ""}</span>
                  {disabled && t.reasons[0] && <span className="block text-xs text-danger">{t.reasons[0].message}</span>}
                </span>
                <span className="tabular-nums text-muted">{t.priceUsd ? `$${Number(t.priceUsd).toPrecision(6)}` : ""}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
