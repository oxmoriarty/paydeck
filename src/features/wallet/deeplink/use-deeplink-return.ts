"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { browserFlowStore, browserProofStash } from "./start-flow";
import { completeSign, MESSAGES, prepareSign, processReturn, type PostJson, type ReturnOutcome } from "./return-handler";

export type ReturnView =
  | { phase: "working" }
  | { phase: "waiting" }
  | { phase: "message"; tone: "error" | "info"; text: string; next?: string }
  | { phase: "ready"; walletName: string; url: string }
  | { phase: "done"; text: string; next: string };

const post: PostJson = async (path, body) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data } as { ok: boolean; data: Record<string, string> };
};

/**
 * Drives the /wallet/return page. The URL is stripped and the flow is taken (single use) synchronously, before any
 * await, so the data, nonce, wallet key and pd_flow never stay in history or a Referer.
 */
export function useDeeplinkReturn() {
  const router = useRouter();
  const [view, setView] = useState<ReturnView>({ phase: "working" });
  // React strict mode runs effects twice in development. The flow can only be taken once.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const search = window.location.search;
    window.history.replaceState(null, "", window.location.pathname);

    const store = browserFlowStore();
    const stash = browserProofStash();
    if (!store || !stash) {
      setTimeout(() => setView({ phase: "message", tone: "error", text: "This browser blocks storage that wallet sign in needs. Allow site data and start again." }), 0);
      return;
    }
    const origin = window.location.origin;
    const outcome: ReturnOutcome = processReturn({ search, origin, store });

    void (async () => {
      switch (outcome.kind) {
        case "none":
          setView(store.hasActive() ? { phase: "waiting" } : { phase: "message", tone: "error", text: MESSAGES.expired });
          return;
        case "expired":
          return setView({ phase: "message", tone: "error", text: MESSAGES.expired });
        case "invalid":
          return setView({ phase: "message", tone: "error", text: MESSAGES.invalid });
        case "cancelled":
          return setView({ phase: "message", tone: "info", text: MESSAGES.cancelled, next: outcome.returnPath });
        case "wallet-error":
          return setView({ phase: "message", tone: "error", text: MESSAGES.walletError, next: outcome.returnPath });
        case "connected": {
          const prepared = await prepareSign({ outcome, store, post, origin });
          if (prepared.kind === "error") return setView({ phase: "message", tone: "error", text: prepared.message, next: outcome.flow.returnPath });
          // Not navigated automatically: Android needs a real user tap to open the wallet app.
          return setView({ phase: "ready", walletName: prepared.walletName, url: prepared.url });
        }
        case "signed": {
          setView({ phase: "working" });
          const result = await completeSign({ outcome, post, stash });
          if (result.kind === "error") return setView({ phase: "message", tone: "error", text: result.message, next: result.returnPath });
          if (result.notice) return setView({ phase: "done", text: result.notice, next: result.returnPath });
          router.replace(result.returnPath);
          router.refresh();
        }
      }
    })();
  }, [router]);

  const cancel = useCallback(() => {
    browserFlowStore()?.clearAll();
    setView({ phase: "message", tone: "info", text: "Cancelled.", next: "/login" });
  }, []);

  return { view, cancel };
}
