"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { fetchEmbeddedInfo } from "@/features/embedded/info";
import { formatCompletion, resetView, type ResetState } from "./reset-view";
import { createPasskey, getAssertion, requestChallenge, webauthnSupported } from "./webauthn-client";

type State = { available: boolean; enabled: boolean; credentials: number } | null;

async function postOk(url: string, body: unknown = {}): Promise<void> {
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
  const [reset, setReset] = useState<ResetState>(null);
  const [step, setStep] = useState<"closed" | "code" | "verified">("closed");
  const [code, setCode] = useState("");
  const [info, setInfo] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/passkey/state", { cache: "no-store" }).catch(() => null);
    const data = res && res.ok ? ((await res.json().catch(() => null)) as State) : null;
    setState(data && data.available ? data : { available: false, enabled: false, credentials: 0 });
    // A reset whose wait is over is completed by this read, so the check state is read again afterwards.
    const rr = await fetch("/api/passkey/reset/state", { cache: "no-store" }).catch(() => null);
    const rd = rr && rr.ok ? ((await rr.json().catch(() => null)) as ResetState) : null;
    setReset(rd);
    if (rd?.completed && data?.enabled) {
      const again = await fetch("/api/passkey/state", { cache: "no-store" }).catch(() => null);
      const d2 = again && again.ok ? ((await again.json().catch(() => null)) as State) : null;
      if (d2 && d2.available) setState(d2);
    }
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

  async function resetStep(fn: () => Promise<void>, failure: string) {
    setError("");
    setInfo("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : failure);
    } finally {
      setBusy(false);
    }
  }

  const sendCode = () =>
    resetStep(async () => {
      await postOk("/api/passkey/reset/email-code");
      setStep("code");
      setInfo("A code was sent to your registered email. Enter it below.");
    }, "The code could not be sent.");

  const verifyCode = () =>
    resetStep(async () => {
      await postOk("/api/passkey/reset/email-verify", { code: code.trim() });
      setCode("");
      setStep("verified");
      setInfo("Email confirmed. You can now request the reset.");
    }, "The code was not accepted.");

  const requestReset = () =>
    resetStep(async () => {
      await postOk("/api/passkey/reset/request");
      setStep("closed");
      setInfo("Reset requested. The check stays on until the waiting period is over.");
      await load();
    }, "The reset was not requested.");

  const cancelReset = () =>
    resetStep(async () => {
      await postOk("/api/passkey/reset/cancel");
      setInfo("Reset cancelled. The check stays on.");
      await load();
    }, "The reset was not cancelled.");

  // Hidden until the server confirms the feature can be used (migration applied, embedded wallet).
  if (!state || !state.available) return null;

  const view = resetView(reset, state.enabled);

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
      {view === "idle" && step === "closed" && (
        <button type="button" className="text-sm underline" onClick={sendCode} disabled={busy} data-testid="passkey-reset-start">
          I lost my passkey
        </button>
      )}
      {view === "idle" && step === "code" && (
        <div className="space-y-2" data-testid="passkey-reset-code">
          <label className="block text-sm" htmlFor="passkey-reset-code-input">
            Code from your email
          </label>
          <input
            id="passkey-reset-code-input"
            className="w-40 rounded border px-2 py-1 text-sm"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <div>
            <Button variant="secondary" onClick={verifyCode} loading={busy} disabled={busy || code.trim().length < 6}>
              Confirm email
            </Button>
          </div>
        </div>
      )}
      {view === "idle" && step === "verified" && (
        <Button variant="secondary" onClick={requestReset} loading={busy} disabled={busy}>
          Request reset (48 hour wait)
        </Button>
      )}
      {view === "waiting" && reset?.pending && (
        <Notice tone="info">
          <span data-testid="passkey-reset-waiting">
            Reset requested. The passkey confirmation stays on until {formatCompletion(reset.pending.completesAt)}. It can take up to a day longer for the daily job to finish it. Cancel any time before then if this was not you.
          </span>
          <span className="mt-2 block">
            <Button variant="secondary" onClick={cancelReset} loading={busy} disabled={busy}>
              Cancel reset
            </Button>
          </span>
        </Notice>
      )}
      {view === "completed" && <Notice tone="info">The passkey confirmation was turned off by your reset. You can turn it on again with a new passkey.</Notice>}
      {info && !error && <Notice tone="info">{info}</Notice>}
    </div>
  );
}
