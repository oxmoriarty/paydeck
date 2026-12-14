"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, KeyRound, LockKeyhole } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { AUTH_CONTROL, AuthField, CardShell, EmailRow, IconCircle } from "@/components/auth-shell";
import { LogoutButton } from "@/features/auth/logout-button";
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

  if (sent) {
    return (
      <CardShell>
        <IconCircle icon={CheckCircle2} />
        <h1 className="text-xl font-semibold">Check your email</h1>
        <p className="max-w-full truncate text-sm text-muted">{email.trim()}</p>
        <Link href="/login" className="inline-flex min-h-11 items-center px-2 text-sm text-muted hover:text-fg">
          Back to log in
        </Link>
      </CardShell>
    );
  }

  return (
    <CardShell>
      <IconCircle icon={KeyRound} />
      <h1 className="text-xl font-semibold">Reset your password</h1>
      <form onSubmit={submit} className="flex w-full flex-col gap-4 text-left" noValidate>
        <AuthField id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Button type="submit" loading={loading} className={`${AUTH_CONTROL} w-full`}>Send reset link</Button>
      </form>
      <Link href="/login" className="inline-flex min-h-11 items-center px-2 text-sm text-muted hover:text-fg">
        Back to log in
      </Link>
    </CardShell>
  );
}

export function UpdatePasswordForm({ email }: { email: string }) {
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
    <CardShell>
      <EmailRow email={email} />
      <IconCircle icon={LockKeyhole} />
      <h1 className="text-xl font-semibold">Set a new password</h1>
      <form onSubmit={submit} className="flex w-full flex-col gap-4 text-left" noValidate>
        <AuthField id="password" label="New password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" loading={loading} className={`${AUTH_CONTROL} w-full`}>Save password</Button>
      </form>
      <LogoutButton link />
    </CardShell>
  );
}
