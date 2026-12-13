"use client";

import { useEffect, useState } from "react";

type Fiat = "NGN" | "USD" | "EUR";

export type Reason = { code: string; message: string };
export type Row = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number;
  /** True for native SOL. A wrapped SOL token account row has the same mint and native false. */
  native?: boolean;
  spendableBaseUnits: string;
  spendableText: string;
  frozenText: string | null;
  fiatText: string;
  priceUsd: string;
  unsupported: Reason[];
};
export type Portfolio = { tokens: Row[]; truncated: boolean; partial: boolean };
export type PortfolioState = { data: Portfolio | null; failed: boolean };

/** Loads the signed in user's spendable tokens in the account's preferred currency. */
export function usePortfolio(currency: Fiat, enabled = true): PortfolioState {
  const [state, setState] = useState<PortfolioState>({ data: null, failed: false });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch(`/api/tokens?currency=${currency}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Portfolio>) : Promise.reject(new Error("failed"))))
      .then((d) => live && setState({ data: d, failed: false }))
      .catch(() => live && setState((s) => ({ ...s, failed: true })));
    return () => {
      live = false;
    };
  }, [currency, enabled]);
  return state;
}
