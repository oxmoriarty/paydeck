"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Notice } from "@/components/ui";
import { browserClient } from "@/lib/supabase/browser";

export function ResetRequestForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    await browserClient().auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/callback?next=/reset-password/update`,
    });
    setLoading(false);
    // Same message whether or not the address has an account.
    setSent(true);
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <h1 className="text-2xl font-semibold">Reset your password</h1>
        <Field id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        {sent && <Notice tone="success">If an account exists for that email, a reset link is on its way.</Notice>}
        <Button type="submit" loading={loading} className="w-full">Send reset link</Button>
      </form>
    </Card>
  );
}

export function UpdatePasswordForm() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 10) return setError("Use at least 10 characters for your password.");
    setLoading(true);
    const { error: err } = await browserClient().auth.updateUser({ password });
    setLoading(false);
    if (err) return setError("Could not update the password. Request a new reset link.");
    // Best effort protections. Neither step blocks or delays the redirect.
    try {
      const { error: outErr } = await browserClient().auth.signOut({ scope: "others" });
      if (outErr) console.error("sign_out_others_failed");
    } catch {
      console.error("sign_out_others_failed");
    }
    void fetch("/api/account/password-changed", { method: "POST" }).catch(() => undefined);
    router.replace("/app");
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <h1 className="text-2xl font-semibold">Choose a new password</h1>
        <Field id="password" label="New password" type="password" autoComplete="new-password" required hint="At least 10 characters." value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" loading={loading} className="w-full">Update password</Button>
      </form>
    </Card>
  );
}
