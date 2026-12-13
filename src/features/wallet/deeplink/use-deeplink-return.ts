"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { browserFlowStore, browserProofStash, browserStorage } from "./start-flow";
import { saveRememberedWallet } from "../remembered-wallet";
import { completeSign, MESSAGES, prepareSign, processReturn, type PostJson, type ReturnOutcome } from "./return-handler";
import { completePayment, completeRefund, preparePayment, prepareRefund, type PostAny } from "./payment-flows";

export type ReturnView =
  | { phase: "working" }
  | { phase: "waiting" }
  | { phase: "message"; tone: "error" | "info"; text: string; next?: string }
  | { phase: "ready"; walletName: string; url: string; summary?: string }
  | { phase: "done"; text: string; next: string };

const post: PostJson = async (path, body) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data } as { ok: boolean; data: Record<string, string> };
};

const postAny = post as PostAny;
const POLL_MS = 3000;
const POLL_MAX = 20;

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
    // Drop abandoned records (dapp secret key, wallet key, session) and an expired replace proof.
    store?.purgeExpired();
    stash?.purgeExpired();
    if (!store || !stash) {
      setTimeout(() => setView({ phase: "message", tone: "error", text: "This browser blocks storage that wallet sign in needs. Allow site data and start again." }), 0);
      return;
    }
    const origin = window.location.origin;
    const outcome: ReturnOutcome = processReturn({ search, origin, store });

    const back = "flow" in outcome ? outcome.flow.returnPath : undefined;
    void (async () => {
     try {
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
          if (outcome.flow.purpose === "pay" || outcome.flow.purpose === "refund") {
            const back = outcome.flow.returnPath;
            const tx = outcome.flow.purpose === "pay" ? await preparePayment({ outcome, store, post: postAny, origin }) : await prepareRefund({ outcome, store, post: postAny, origin });
            if (tx.kind !== "ready") return setView({ phase: "message", tone: "error", text: tx.message, next: back });
            // preparePayment already checked that the server bound the order to this address. For an account that is the verified wallet.
            if (outcome.flow.purpose === "pay" && outcome.flow.context.guest === false) saveRememberedWallet(browserStorage(), { walletId: outcome.flow.walletId, address: outcome.address });
            return setView({ phase: "ready", walletName: tx.walletName, url: tx.url, summary: tx.summary });
          }
          const prepared = await prepareSign({ outcome, store, post, origin });
          if (prepared.kind === "error") return setView({ phase: "message", tone: "error", text: prepared.message, next: outcome.flow.returnPath });
          // Not navigated automatically: Android needs a real user tap to open the wallet app.
          return setView({ phase: "ready", walletName: prepared.walletName, url: prepared.url });
        }
        case "signed-transaction":
        case "sent": {
          setView({ phase: "working" });
          const result =
            outcome.kind === "sent"
              ? await completeRefund({ outcome, post: postAny })
              : await completePayment({ outcome, post: postAny });
          if (result.kind === "error") return setView({ phase: "message", tone: "error", text: result.message, next: result.returnPath });
          const text = result.notice ?? "Done.";
          setView({ phase: "done", text, next: result.returnPath });
          if (result.pollPath) {
            // Same reconcile polling as the Wallet Standard checkout. The server decides the status.
            for (let i = 0; i < POLL_MAX; i++) {
              await new Promise((r) => setTimeout(r, POLL_MS));
              let res: Awaited<ReturnType<PostAny>>;
              try {
                res = await postAny(result.pollPath, {});
              } catch {
                return setView({ phase: "message", tone: "info", text: MESSAGES.pollFailed, next: result.returnPath });
              }
              const status = (res.data.payment as { status?: string; failure?: string | null } | undefined)?.status;
              if (res.ok && status === "confirmed") return setView({ phase: "done", text: "Payment confirmed on Solana.", next: result.returnPath });
              if (res.ok && (status === "failed" || status === "expired" || status === "requires_review")) {
                return setView({ phase: "message", tone: "error", text: status === "requires_review" ? "This payment needs review. Do not pay again." : "The payment did not go through.", next: result.returnPath });
              }
            }
          }
          return;
        }
        case "signed": {
          setView({ phase: "working" });
          const result = await completeSign({ outcome, post, stash });
          if (result.kind === "error") return setView({ phase: "message", tone: "error", text: result.message, next: result.returnPath });
          // Verified by the server (sign in, link or replace): remember this wallet app for this address on this device.
          if (outcome.flow.expectedAddress && (outcome.flow.purpose === "login" || outcome.flow.purpose === "link" || outcome.flow.purpose === "replace-new")) {
            saveRememberedWallet(browserStorage(), { walletId: outcome.flow.walletId, address: outcome.flow.expectedAddress });
          }
          if (result.notice) return setView({ phase: "done", text: result.notice, next: result.returnPath });
          router.replace(result.returnPath);
          router.refresh();
        }
      }
     } catch {
      // Network failure after the flow was consumed. Show a way out instead of a spinner.
      setView({ phase: "message", tone: "error", text: MESSAGES.networkFailed, ...(back ? { next: back } : {}) });
     }
    })();
  }, [router]);

  const cancel = useCallback(() => {
    browserFlowStore()?.clearAll();
    browserProofStash()?.clear();
    setView({ phase: "message", tone: "info", text: "Cancelled.", next: "/login" });
  }, []);

  return { view, cancel };
}
