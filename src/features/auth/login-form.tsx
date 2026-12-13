"use client";

import { BROWSER_LINK_MESSAGE, INVALID_LINK_MESSAGE } from "@/lib/auth/callback-failure";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Wallet } from "lucide-react";
import { Button, Card, Field, Notice } from "@/components/ui";
import { signupUrlFor } from "@/lib/auth/return-to";
import { browserClient } from "@/lib/supabase/browser";
import { browserFlowStore, browserStorage } from "@/features/wallet/deeplink/start-flow";
import { saveRememberedWallet } from "@/features/wallet/remembered-wallet";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { connectWallet, listWallets, signChallengeMessage, type SolanaWallet } from "@/features/wallet/wallet-standard";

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
      router.replace(returnTo);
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
      const signature = await signChallengeMessage(wallet, account, challenge.data.message);
      const verified = await postJson("/api/wallet/verify", {
        walletAddress: address,
        challengeId: challenge.data.challengeId,
        nonce: challenge.data.nonce,
        signature,
      });
      if (!verified.ok) return setError("This wallet is not linked to an account, or verification failed.");
      // Remember on this device which wallet app this verified wallet uses, so Send can open it directly.
      saveRememberedWallet(browserStorage(), { standardName: wallet.name, address });
      // A new session starts clean: no order, quote or unsigned transaction from before login is kept.
      browserFlowStore()?.clearAll();
      router.replace(returnTo);
      router.refresh();
    } catch {
      setError("Wallet sign in was cancelled or failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="space-y-6">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <h1 className="text-2xl font-semibold">Log in to Paydeck</h1>
        <Field id="identifier" label="Email or username" autoComplete="username" autoCapitalize="none" required value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
        <Field id="password" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" loading={loading} className="w-full">
          Log in
        </Button>
        <div className="flex justify-between text-sm">
          <a className="text-accent underline" href="/reset-password">Forgot password</a>
          <a className="text-accent underline" href={signupUrlFor(returnTo)}>Create account</a>
        </div>
      </form>
      <div className="space-y-2 border-t border-border pt-4">
          <p className="text-sm text-muted">Or sign in with a wallet already linked to your account.</p>
          {wallets.map((w) => (
            <Button key={w.name} variant="secondary" className="w-full justify-start" disabled={loading} onClick={() => walletLogin(w)}>
              <Wallet className="size-4" aria-hidden />
              {w.name}
            </Button>
          ))}
          <WalletPicker detected={wallets} deeplink={{ purpose: "login", returnPath: returnTo }} />
        </div>
    </Card>
  );
}
