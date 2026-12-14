"use client";

import { BROWSER_LINK_MESSAGE, INVALID_LINK_MESSAGE } from "@/lib/auth/callback-failure";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Notice } from "@/components/ui";
import { AUTH_CONTROL, AuthField, AuthShell, OrDivider } from "@/components/auth-shell";
import { signupUrlFor } from "@/lib/auth/return-to";
import { browserClient } from "@/lib/supabase/browser";
import { browserFlowStore, browserStorage } from "@/features/wallet/deeplink/start-flow";
import { saveRememberedWallet } from "@/features/wallet/remembered-wallet";
import { LoginWallets } from "./login-wallets";
import { connectWallet, listWallets, signChallengeProof, type SolanaWallet } from "@/features/wallet/wallet-standard";

const GENERIC = "Email, username or password is incorrect.";

async function postJson(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data } as { ok: boolean; data: Record<string, string> };
}

export function LoginForm({ linkError, browserError, returnTo = "/app" }: { linkError?: boolean; browserError?: boolean; returnTo?: string }) {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(browserError ? BROWSER_LINK_MESSAGE : linkError ? INVALID_LINK_MESSAGE : "");
  const [loading, setLoading] = useState(false);
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setWallets(listWallets()), 0);
    return () => clearTimeout(t);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (identifier.includes("@")) {
        const { error: err } = await browserClient().auth.signInWithPassword({ email: identifier.trim(), password });
        if (err) return setError(GENERIC);
      } else {
        const res = await postJson("/api/auth/username-login", { username: identifier, password });
        if (!res.ok) return setError(res.data.error === "rate_limited" ? (res.data.message ?? GENERIC) : GENERIC);
      }
      // A new session starts clean: no order, quote or unsigned transaction from before login is kept.
      browserFlowStore()?.clearAll();
      // /signup resumes an unfinished account at its step, and sends a finished one on to the destination.
      router.replace(signupUrlFor(returnTo));
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  async function walletLogin(wallet: SolanaWallet) {
    setError("");
    setLoading(true);
    try {
      const { address, account } = await connectWallet(wallet);
      const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose: "login" });
      if (!challenge.ok) return setError(challenge.data.message ?? "Wallet sign in failed.");
      const signed = await signChallengeProof(wallet, account, challenge.data.message);
      const verified = await postJson("/api/wallet/verify", {
        walletAddress: address,
        challengeId: challenge.data.challengeId,
        nonce: challenge.data.nonce,
        ...signed,
      });
      if (!verified.ok) return setError("This wallet is not linked to an account, or verification failed.");
      // Remember on this device which wallet app this verified wallet uses, so Send can open it directly.
      saveRememberedWallet(browserStorage(), { standardName: wallet.name, address });
      // A new session starts clean: no order, quote or unsigned transaction from before login is kept.
      browserFlowStore()?.clearAll();
      // /signup resumes an unfinished account at its step, and sends a finished one on to the destination.
      router.replace(signupUrlFor(returnTo));
      router.refresh();
    } catch {
      setError("Wallet sign in was cancelled or failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <h1 className="pb-2 text-center text-2xl font-medium">Log in to Paydeck</h1>
        <AuthField id="identifier" label="Email or username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
        <div className="space-y-1">
          <AuthField id="password" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="text-right">
            <a className="inline-flex min-h-11 items-center text-sm text-accent underline" href="/reset-password">
              Forgot password?
            </a>
          </div>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" loading={loading} className={`${AUTH_CONTROL} w-full`}>
          Log in
        </Button>
      </form>
      <OrDivider />
      <LoginWallets detected={wallets} busy={loading} returnTo={returnTo} onSignIn={walletLogin} onError={setError} />
      <p className="pt-2 text-center text-sm text-muted">
        New to Paydeck?{" "}
        <a className="inline-flex min-h-11 items-center text-accent underline" href={signupUrlFor(returnTo)}>
          Create an account
        </a>
      </p>
    </AuthShell>
  );
}
