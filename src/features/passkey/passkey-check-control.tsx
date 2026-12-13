"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { fetchEmbeddedInfo } from "@/features/embedded/info";
import { createPasskey, getAssertion, requestChallenge, webauthnSupported } from "./webauthn-client";

type State = { available: boolean; enabled: boolean; credentials: number } | null;

async function postOk(url: string, body: unknown): Promise<void> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new Error(data.message ?? "The passkey check could not be changed.");
}

/**
 * Paydeck's own optional passkey check at Send. Off by default. This is separate from the passkey or password that recovers the
 * wallet. It protects the Send action in Paydeck. It does not protect the wallet key.
 */
export function PasskeyCheckControl() {
  const [state, setState] = useState<State>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [supported, setSupported] = useState(true);

  const load = useCallback(async () => {
    const res = await fetch("/api/passkey/state", { cache: "no-store" }).catch(() => null);
    const data = res && res.ok ? ((await res.json().catch(() => null)) as State) : null;
    setState(data && data.available ? data : { available: false, enabled: false, credentials: 0 });
    // Checkout reads this value before signing, so it is refreshed whenever the setting changes.
    await fetchEmbeddedInfo(true);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setSupported(webauthnSupported());
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function turnOn() {
    setError("");
    setBusy(true);
    try {
      const reg = await requestChallenge("register");
      const created = await createPasskey(reg, []);
      await postOk("/api/passkey/register", created);
      // Proof that the stored key is the real one: one assertion with the new passkey before the check is switched on.
      const ch = await requestChallenge("enable");
      await postOk("/api/passkey/enable", await getAssertion(ch));
      await load();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The passkey check was not turned on.");
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setError("");
    setBusy(true);
    try {
      const ch = await requestChallenge("disable");
      await postOk("/api/passkey/disable", await getAssertion(ch));
      await load();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The passkey check was not turned off.");
    } finally {
      setBusy(false);
    }
  }

  // Hidden until the server confirms the feature can be used (migration applied, embedded wallet).
  if (!state || !state.available) return null;

  return (
    <div className="space-y-2" data-testid="passkey-check">
      <h4 className="text-sm font-semibold">Passkey confirmation at Send</h4>
      <p className="text-sm text-muted">
        Off by default. When it is on, pressing Send in Paydeck also asks you to confirm with a passkey on this device, and Paydeck&apos;s server checks the result before
        anything is submitted. Turning it off needs a passkey confirmation too. This protects the Send action in Paydeck. It does not protect your wallet key: someone who
        has your key, or your wallet recovery passkey or password, can move funds without Paydeck. It is separate from the passkey that recovers your wallet. The passkey works
        only on this Paydeck address, not on test or preview copies. If you lose it you cannot send from Paydeck until you move your funds out with Export key and replace the
        wallet.
      </p>
      {!supported && <Notice tone="info">This browser cannot create passkeys, so the check cannot be turned on here.</Notice>}
      {state.enabled ? (
        <Button variant="secondary" onClick={turnOff} loading={busy} disabled={busy}>
          Turn off passkey confirmation
        </Button>
      ) : (
        <Button variant="secondary" onClick={turnOn} loading={busy} disabled={busy || !supported}>
          Turn on passkey confirmation
        </Button>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
