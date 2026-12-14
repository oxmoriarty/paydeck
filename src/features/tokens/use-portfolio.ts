"use client";

import { useCallback, useEffect, useState } from "react";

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
  /** The value in the account's currency as a plain decimal string (the API sends it with every row). */
  fiatValue?: string;
  priceUsd: string;
  /** One token's price in the account's currency, as text. */
  priceText?: string;
  /** CoinGecko 24 hour price change in percent. Absent when CoinGecko sent none. */
  change24hPct?: number;
  unsupported: Reason[];
};
export type Portfolio = { tokens: Row[]; truncated: boolean; partial: boolean };
/** Why the portfolio could not load, from the safe `source` the API returns. "unknown" covers network errors and anything else. */
export type PortfolioFailure = "market" | "wallet" | "unknown";
export type PortfolioState = {
  data: Portfolio | null;
  failed: boolean;
  /** Present when failed. */
  reason?: PortfolioFailure;
  /** Loads again. Present on states from usePortfolio. */
  retry?: () => void;
};

export const PORTFOLIO_ERROR_TEXT: Record<PortfolioFailure, string> = {
  market: "Token prices are unavailable right now.",
  wallet: "Your wallet balance couldn't be read right now.",
  unknown: "Your tokens are unavailable right now. Try again shortly.",
};

/** Maps the API's `source` field to a failure reason. Anything unexpected is "unknown". */
export function failureReason(body: unknown): PortfolioFailure {
  const source = typeof body === "object" && body !== null ? (body as { source?: unknown }).source : undefined;
  return source === "market" || source === "wallet" ? source : "unknown";
}

class LoadError extends Error {
  constructor(readonly reason: PortfolioFailure) {
    super("portfolio_failed");
  }
}

/** Loads the signed in user's spendable tokens in the account's preferred currency. */
export function usePortfolio(currency: Fiat, enabled = true): PortfolioState {
  const [state, setState] = useState<{ data: Portfolio | null; failed: boolean; reason?: PortfolioFailure }>({ data: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch(`/api/tokens?currency=${currency}`, { cache: "no-store" })
      .then(async (r) => {
        if (r.ok) return (await r.json()) as Portfolio;
        throw new LoadError(failureReason(await r.json().catch(() => null)));
      })
      .then((d) => live && setState({ data: d, failed: false }))
      .catch((e) => live && setState((s) => ({ ...s, failed: true, reason: e instanceof LoadError ? e.reason : "unknown" })));
    return () => {
      live = false;
    };
  }, [currency, enabled, attempt]);
  const retry = useCallback(() => {
    setState((s) => ({ ...s, failed: false, reason: undefined }));
    setAttempt((n) => n + 1);
  }, []);
  return { ...state, retry };
}
