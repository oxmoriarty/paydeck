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
    <div className="space-y-4" data-testid="embedded-wallet-panel">
      <EmbeddedMount />
      <h3 className="text-base font-semibold">Your Paydeck wallet</h3>
      <p className="text-sm text-muted">
        This wallet was created for you in Paydeck. Its key is split so that Paydeck never sees or stores it. You pay your own network fees.{" "}
        <Link href="/app/deposit" className="text-accent underline">
          Deposit
        </Link>
      </p>
      <p className="text-sm text-muted">
        Recovery: {recovery === "passkey" ? "a passkey" : recovery === "password" ? "a password you set" : "a passkey or a password"} recovers this wallet on a new device. Paydeck cannot recover it for you.
        Paydeck&apos;s 48 hour wallet recovery is only for wallets you connected from another app.
      </p>

      <PasskeyCheckControl />

      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Export key</h4>
        <p className="text-sm text-muted">
          Show your private key so you can move to another wallet app. The key stays hidden until you tap Reveal. If you turned on the Paydeck passkey check you confirm with
          your passkey first, then you verify with your recovery method. Anyone who has the key controls the funds, so keep it private. The key is shown for 30 seconds on
          this screen, then removed. It is never sent to Paydeck&apos;s server.
        </p>
        {exported === null && (
          <Button variant="secondary" onClick={revealKey} loading={busy} disabled={!api || busy}>
            Reveal key
          </Button>
        )}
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
