"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, ChevronRight, KeyRound, X } from "lucide-react";
import { Button } from "@/components/ui";
import { browserProofStash } from "@/features/wallet/deeplink/start-flow";
import { RecoverWallet, type RecoverySummary } from "./recover-wallet";
import { ReplaceWallet } from "./replace-wallet";
import { SettingRow } from "./setting-row";

type Step = "ask" | "replace" | "recover";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * One "Change wallet" button. It opens a bottom sheet on phones and a centered dialog from 768px, asking whether the person still
 * has the current wallet. Yes runs the quick replace, No runs the lost wallet recovery. While a recovery is pending the row shows its
 * status with Cancel instead. The replace and recovery logic itself is unchanged (ReplaceWallet, RecoverWallet).
 */
export function ChangeWallet({
  userId,
  walletKind,
  embeddedEnabled,
  recovery,
  merchant,
}: {
  userId: string;
  walletKind: "external" | "embedded";
  embeddedEnabled: boolean;
  recovery: RecoverySummary;
  merchant: boolean;
}) {
  const embedded = walletKind === "embedded";
  const pending = recovery?.status === "pending";
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("ask");
  const trigger = useRef<HTMLSpanElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A first signature collected through the wallet app return flow is waiting for the new wallet: reopen the replace step.
    const t = setTimeout(() => {
      if (browserProofStash()?.peek(userId)) {
        setStep("replace");
        setOpen(true);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [userId]);

  function close() {
    setOpen(false);
    setStep("ask");
    trigger.current?.querySelector("button")?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const first = dialog.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
  }, [open, step]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.stopPropagation();
      return close();
    }
    if (e.key !== "Tab" || !dialog.current) return;
    const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) return;
    const firstEl = items[0];
    const lastEl = items[items.length - 1];
    if (e.shiftKey && document.activeElement === firstEl) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && document.activeElement === lastEl) {
      e.preventDefault();
      firstEl.focus();
    }
  }

  if (pending) {
    return <SettingRow icon={KeyRound} title="Change wallet" below={<RecoverWallet recovery={recovery} view="pending" />} />;
  }

  // A Paydeck wallet has no recovery path (its own recovery method applies), so it goes straight to the replace step.
  const current: Step = embedded && step === "ask" ? "replace" : step;
  const choice = "flex min-h-14 w-full items-center gap-3 rounded-xl border border-border bg-bg px-4 py-2 text-left hover:bg-[#222226] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

  return (
    <>
      <SettingRow
        icon={KeyRound}
        title="Change wallet"
        description="Switch the wallet linked to your account."
        control={
          <span ref={trigger}>
            <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
              Change wallet
            </Button>
          </span>
        }
      />
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center md:p-6">
          <div
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-wallet-title"
            onKeyDown={onKeyDown}
            className="sheet-up max-h-dvh w-full max-w-md space-y-4 overflow-y-auto rounded-t-3xl border border-border bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:rounded-2xl md:p-6"
          >
            <div className="flex items-center gap-2">
              {current !== "ask" && !embedded && (
                <button
                  type="button"
                  aria-label="Back"
                  onClick={() => setStep("ask")}
                  className="-ml-2 inline-flex size-11 items-center justify-center rounded-full hover:bg-bg focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <ArrowLeft className="size-5" aria-hidden />
                </button>
              )}
              <h2 id="change-wallet-title" className="flex-1 text-base font-semibold">
                {current === "ask" ? "Do you still have your current wallet?" : current === "replace" ? "Change wallet" : "Lost wallet"}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={close}
                className="-mr-2 inline-flex size-11 items-center justify-center rounded-full hover:bg-bg focus-visible:outline-2 focus-visible:outline-accent"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>
            {current === "ask" && (
              <div className="space-y-2">
                <button type="button" className={choice} onClick={() => setStep("replace")}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">Yes, I have it</span>
                    <span className="block text-xs text-muted">Sign with both wallets. Done right away.</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-muted" aria-hidden />
                </button>
                <button type="button" className={choice} onClick={() => setStep("recover")}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">No, I lost it</span>
                    <span className="block text-xs text-muted">Email code, then a 48 hour wait.</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-muted" aria-hidden />
                </button>
              </div>
            )}
            {current === "replace" && <ReplaceWallet userId={userId} walletKind={walletKind} embeddedEnabled={embeddedEnabled} />}
            {current === "recover" && <RecoverWallet recovery={recovery} view="start" merchant={merchant} />}
          </div>
        </div>
      )}
    </>
  );
}
