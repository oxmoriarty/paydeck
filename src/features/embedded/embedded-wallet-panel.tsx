"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { PasskeyCheckControl } from "@/features/passkey/passkey-check-control";
import { getAssertion, requestChallenge } from "@/features/passkey/webauthn-client";
import { embeddedErrorMessage } from "@/lib/embedded/errors";
import { EmbeddedMount } from "./embedded-mount";
import { createKeyReveal, passkeyConfirmNeeded } from "./key-reveal";
import { useEmbeddedApi } from "./use-embedded-api";

/** Fresh Paydeck passkey confirmation right before the key is exported, when the person has the check on. */
async function confirmPasskeyIfOn(): Promise<void> {
  const needed = await passkeyConfirmNeeded(async () => {
    const res = await fetch("/api/passkey/state", { cache: "no-store" });
    return res.ok ? ((await res.json()) as { available?: boolean; enabled?: boolean }) : null;
  });
  if (!needed) return;
  const ch = await requestChallenge("enable");
  const r = await fetch("/api/passkey/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(await getAssertion(ch)) });
  if (!r.ok) {
    const d = (await r.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "The passkey was not confirmed. The key was not shown.");
  }
}

/** Settings for an account whose wallet is a Paydeck (Openfort) wallet. Openfort's verification runs before a key is shown. */
export function EmbeddedWalletPanel({ address }: { address: string }) {
  const { api, version } = useEmbeddedApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [exported, setExported] = useState<string | null>(null);
  const reveal = useRef<ReturnType<typeof createKeyReveal> | null>(null);
  const apiRef = useRef(api);
  const recovery = version >= 0 && api ? api.recoveryMethod() : null;

  useEffect(() => {
    apiRef.current = api;
  });

  useEffect(() => {
    const r = createKeyReveal({
      verify: confirmPasskeyIfOn,
      exportKey: async () => {
        const current = apiRef.current;
        if (!current) throw new Error("Your Paydeck wallet is still loading. Wait a moment and try again.");
        return current.exportKey(address);
      },
      onChange: setExported,
    });
    reveal.current = r;
    // Leaving the tab hides the key. Unmount (navigation) clears it too.
    const onHidden = () => {
      if (document.visibilityState === "hidden") r.hide();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      r.dispose();
      reveal.current = null;
    };
  }, [address]);

  async function revealKey() {
    if (!reveal.current) return;
    setError("");
    setBusy(true);
    try {
      await reveal.current.reveal();
    } catch (e) {
      setError(embeddedErrorMessage(e, "The key was not exported."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 px-4 py-2 md:px-5" data-testid="embedded-wallet-panel">
      <EmbeddedMount />
      <div className="flex min-h-12 items-center gap-3">
        <p className="min-w-0 flex-1 text-sm font-medium">Deposit</p>
        <Link href="/app/deposit" className="inline-flex min-h-11 items-center rounded-xl border border-border bg-bg px-4 text-sm font-semibold hover:bg-[#222226]">
          Deposit
        </Link>
      </div>
      <p className="text-xs text-muted">
        Recovery: {recovery === "passkey" ? "a passkey" : recovery === "password" ? "a password you set" : "a passkey or a password"}.
      </p>

      <PasskeyCheckControl />

      <div className="space-y-2">
        <div className="flex min-h-12 items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">Export key</p>
            <p className="text-xs text-muted">Shown for 30 seconds. Keep it private.</p>
          </div>
          {exported === null && (
            <Button variant="secondary" onClick={revealKey} loading={busy} disabled={!api || busy}>
              Reveal key
            </Button>
          )}
        </div>
        {!api && <p className="text-xs text-muted">Loading your wallet.</p>}
        {exported !== null && (
          <div className="space-y-2">
            <p className="break-all rounded-lg border border-border bg-bg p-3 font-mono text-xs" data-testid="exported-key">
              {exported}
            </p>
            <Button variant="secondary" onClick={() => reveal.current?.hide()}>
              Hide key
            </Button>
          </div>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
