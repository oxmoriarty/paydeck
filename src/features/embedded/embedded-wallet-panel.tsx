"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { PasskeyCheckControl } from "@/features/passkey/passkey-check-control";
import { embeddedErrorMessage } from "@/lib/embedded/errors";
import { EmbeddedMount } from "./embedded-mount";
import { useEmbeddedApi } from "./use-embedded-api";

const KEY_VISIBLE_MS = 60_000;

/** Settings for an account whose wallet is a Paydeck (Openfort) wallet. Openfort's verification runs before a key is shown. */
export function EmbeddedWalletPanel({ address }: { address: string }) {
  const { api, version } = useEmbeddedApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [exported, setExported] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recovery = version >= 0 && api ? api.recoveryMethod() : null;

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function hideKey() {
    if (timer.current) clearTimeout(timer.current);
    setExported(null);
  }

  async function exportKey() {
    if (!api) return;
    setError("");
    setBusy(true);
    try {
      const key = await api.exportKey(address);
      setExported(key);
      timer.current = setTimeout(() => setExported(null), KEY_VISIBLE_MS);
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
          Show your private key so you can move to another wallet app. You verify with your recovery method first. Anyone who has the key controls the funds, so keep it
          private. The key is shown for one minute on this screen and is never sent to Paydeck&apos;s server.
        </p>
        <Button variant="secondary" onClick={exportKey} loading={busy} disabled={!api || busy || exported !== null}>
          Export key
        </Button>
        {!api && <p className="text-xs text-muted">Loading your wallet.</p>}
        {exported && (
          <div className="space-y-2">
            <p className="break-all rounded-lg border border-border bg-bg p-3 font-mono text-xs" data-testid="exported-key">
              {exported}
            </p>
            <Button variant="secondary" onClick={hideKey}>
              Hide key
            </Button>
          </div>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
