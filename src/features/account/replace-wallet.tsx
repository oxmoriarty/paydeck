"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Wallet } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { connectWallet, listWallets, onWalletsChange, signChallengeMessage, type SolanaWallet } from "@/features/wallet/wallet-standard";

async function postJson(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data } as { ok: boolean; data: Record<string, string> };
}

export function ReplaceWallet() {
  const router = useRouter();
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const refresh = useCallback(() => setWallets(listWallets()), []);
  useEffect(() => {
    const t = setTimeout(refresh, 0);
    const off = onWalletsChange(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refresh]);

  async function replace(wallet: SolanaWallet) {
    setError("");
    setDone(false);
    setBusy(wallet.name);
    try {
      const { address, account } = await connectWallet(wallet);
      const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose: "wallet-link" });
      if (!challenge.ok) throw new Error(challenge.data.message ?? "Could not start verification.");
      const signature = await signChallengeMessage(wallet, account, challenge.data.message);
      const verified = await postJson("/api/wallet/verify", {
        walletAddress: address,
        challengeId: challenge.data.challengeId,
        nonce: challenge.data.nonce,
        signature,
        walletName: wallet.name,
      });
      if (!verified.ok) throw new Error(verified.data.message ?? "Wallet verification failed.");
      setDone(true);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Wallet connection was cancelled or failed. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        Choose the new wallet and sign one message with it. This does not move funds. Future payments go to the new wallet. Past
        payments, receipts and refunds keep the wallet they used.
      </p>
      {wallets.length === 0 ? (
        <Notice tone="info">No Solana wallet found in this browser. Install Phantom or Solflare, then reload this page.</Notice>
      ) : (
        <ul className="space-y-2">
          {wallets.map((w) => (
            <li key={w.name}>
              <Button variant="secondary" className="w-full justify-start" loading={busy === w.name} disabled={busy !== null} onClick={() => replace(w)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {w.icon ? <img src={w.icon} alt="" className="size-5 rounded" /> : <Wallet className="size-5" aria-hidden />}
                Use {w.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {done && <Notice tone="info">Your wallet was replaced.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
