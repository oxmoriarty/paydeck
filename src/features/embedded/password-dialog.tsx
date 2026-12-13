"use client";

import { useState } from "react";
import { Button, Field, Notice } from "@/components/ui";

export type PasswordPurpose = "create" | "recover";

export const MIN_RECOVERY_PASSWORD = 12;

/** Paydeck's own dialog (not an Openfort screen) used only when passkey recovery is not available on this device. */
export function PasswordDialog({ purpose, onSubmit, onCancel }: { purpose: PasswordPurpose; onSubmit: (password: string) => void; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const creating = purpose === "create";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (creating && password.length < MIN_RECOVERY_PASSWORD) return setError(`Use at least ${MIN_RECOVERY_PASSWORD} characters.`);
    if (creating && password !== confirm) return setError("The two passwords do not match.");
    if (!creating && password.length === 0) return setError("Enter your wallet password.");
    onSubmit(password);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="wallet-password-title">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-surface p-5">
        <h2 id="wallet-password-title" className="text-lg font-semibold">
          {creating ? "Set a wallet password" : "Enter your wallet password"}
        </h2>
        <p className="text-sm text-muted">
          {creating
            ? "Passkeys are not available on this device, so a password protects the recovery of your wallet. Paydeck cannot reset it. If you lose the password and this device, the wallet cannot be recovered."
            : "This is the password you set when you created your Paydeck wallet. Paydeck never sees it."}
        </p>
        <Field id="wallet-password" label="Password" type="password" autoComplete={creating ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
        {creating && <Field id="wallet-password-confirm" label="Repeat password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex gap-2">
          <Button type="submit">Continue</Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
