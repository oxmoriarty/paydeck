"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { EmbeddedMount } from "./embedded-mount";
import { useEmbeddedApi } from "./use-embedded-api";

/** Settings for an account whose wallet is a Paydeck (Privy) wallet. Privy's own screens do the verification. */
export function EmbeddedWalletPanel({ address }: { address: string }) {
  const { api, version } = useEmbeddedApi();
  const [busy, setBusy] = useState<"mfa" | "export" | null>(null);
  const [error, setError] = useState("");
  // `version` changes when Privy reports a new MFA state, which re-reads it here.
  const enrolled = version >= 0 && api ? api.mfa.passkeyEnrolled() : null;

  async function toggleMfa() {
    if (!api) return;
    setError("");
    setBusy("mfa");
    try {
      if (enrolled) await api.mfa.unenrollPasskey();
      else await api.mfa.enrollPasskey();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Passkey protection was not changed.");
    } finally {
      setBusy(null);
    }
  }

  async function exportKey() {
    if (!api) return;
    setError("");
    setBusy("export");
    try {
      await api.exportWallet(address);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The key was not exported.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4" data-testid="embedded-wallet-panel">
      <EmbeddedMount />
      <h3 className="text-base font-semibold">Your Paydeck wallet</h3>
      <p className="text-sm text-muted">
        This wallet was created for you in Paydeck and is held through Privy. Paydeck never sees its key.{" "}
        <Link href="/app/deposit" className="text-accent underline">
          Deposit
        </Link>
      </p>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Passkey protection</h4>
        <p className="text-sm text-muted">
          Off by default. With it off, pressing Send signs the payment with no extra prompt. We recommend turning it on: a passkey is then needed to sign, to export
          your key and to turn this protection off.
        </p>
        <Button variant="secondary" onClick={toggleMfa} loading={busy === "mfa"} disabled={!api || busy !== null}>
          {enrolled ? "Turn off passkey protection" : "Turn on passkey protection"}
        </Button>
        {!api && <p className="text-xs text-muted">Loading your wallet.</p>}
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Export key</h4>
        <p className="text-sm text-muted">Show your private key so you can move to another wallet app. Privy asks you to verify first. Anyone who has the key controls the funds, so keep it private.</p>
        <Button variant="secondary" onClick={exportKey} loading={busy === "export"} disabled={!api || busy !== null}>
          Export key
        </Button>
      </div>

      <p className="text-sm text-muted">
        Recovery: Privy handles recovery of this wallet. Paydeck&apos;s 48 hour wallet recovery is only for wallets you connected from another app.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
