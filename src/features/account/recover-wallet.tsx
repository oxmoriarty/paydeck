"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Notice } from "@/components/ui";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { connectWallet, listWallets, onWalletsChange, signChallengeMessage, type SolanaWallet } from "@/features/wallet/wallet-standard";

export type RecoverySummary = {
  id: string;
  status: "pending" | "cancelled" | "completed" | "rejected";
  new_address: string;
  completes_at: string;
  merchant_review_state: "not_required" | "pending" | "approved" | "rejected";
  request_notification: string | null;
} | null;

async function postJson(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data } as { ok: boolean; data: Record<string, string> };
}

/** Lost wallet recovery. Creates a pending request only. The wallet changes after a 48 hour cooldown. */
export function RecoverWallet({ recovery }: { recovery: RecoverySummary }) {
  const router = useRouter();
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [stage, setStage] = useState<"idle" | "code" | "wallet">("idle");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const refresh = useCallback(() => setWallets(listWallets()), []);
  useEffect(() => {
    const t = setTimeout(refresh, 0);
    const off = onWalletsChange(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refresh]);

  async function run(key: string, fn: () => Promise<void>) {
    setError("");
    setInfo("");
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const sendCode = () =>
    run("send", async () => {
      const r = await postJson("/api/wallet/recovery/email-code", {});
      if (!r.ok) throw new Error(r.data.message ?? "Could not request a code.");
      setInfo(r.data.message);
      setStage("code");
    });
  const verifyCode = () =>
    run("verify", async () => {
      const r = await postJson("/api/wallet/recovery/email-verify", { code });
      if (!r.ok) throw new Error(r.data.message ?? "That code is not valid.");
      setStage("wallet");
    });
  const request = (wallet: SolanaWallet) =>
    run(wallet.name, async () => {
      const { address, account } = await connectWallet(wallet);
      const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose: "wallet-recovery" });
      if (!challenge.ok) throw new Error(challenge.data.message ?? "Could not start verification.");
      const signature = await signChallengeMessage(wallet, account, challenge.data.message);
      const r = await postJson("/api/wallet/recovery/request", {
        newWalletAddress: address,
        proof: { challengeId: challenge.data.challengeId, nonce: challenge.data.nonce, signature },
      });
      if (!r.ok) throw new Error(r.data.message ?? "Recovery request failed.");
      setInfo(r.data.message);
      setStage("idle");
      router.refresh();
    });
  const act = (path: string, key: string) =>
    run(key, async () => {
      const r = await postJson(path, { requestId: recovery?.id });
      if (!r.ok) throw new Error(r.data.message ?? "That did not work.");
      router.refresh();
    });

  const pending = recovery?.status === "pending" ? recovery : null;

  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold">Lost your wallet?</h3>
      {pending ? (
        <div className="space-y-2">
          <Notice tone="info">
            Recovery pending for {pending.new_address.slice(0, 4)}...{pending.new_address.slice(-4)}. The wallet does not change before{" "}
            {new Date(pending.completes_at).toLocaleString()}.
            {pending.merchant_review_state === "pending" && " Merchant accounts also need an administrator review."}
            {pending.merchant_review_state === "approved" && " The administrator review is approved."}
            {pending.request_notification !== "sent" && " A security email was not sent because email delivery is not available."}
          </Notice>
          <div className="flex gap-2">
            <Button variant="secondary" loading={busy === "cancel"} disabled={busy !== null} onClick={() => act("/api/wallet/recovery/cancel", "cancel")}>
              Cancel recovery
            </Button>
            <Button loading={busy === "complete"} disabled={busy !== null} onClick={() => act("/api/wallet/recovery/complete", "complete")}>
              Complete recovery
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted">
            If you no longer have your current wallet, start recovery. You verify your registered email and sign with the new wallet. The new wallet
            becomes active only after a 48 hour waiting period, and you can cancel any time before then. Pending payments keep their original recipient.
          </p>
          {stage === "idle" && (
            <Button variant="secondary" loading={busy === "send"} disabled={busy !== null} onClick={sendCode}>
              Start recovery
            </Button>
          )}
          {stage === "code" && (
            <div className="space-y-2">
              <Field id="recovery-code" label="Email code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
              <Button loading={busy === "verify"} disabled={busy !== null || code.length < 6} onClick={verifyCode}>
                Verify code
              </Button>
            </div>
          )}
          {stage === "wallet" && (
            <div className="space-y-2">
              <ul className="space-y-2">
              {wallets.map((w) => (
                <li key={w.name}>
                  <Button variant="secondary" className="w-full justify-start" loading={busy === w.name} disabled={busy !== null} onClick={() => request(w)}>
                    Use {w.name} as the new wallet
                  </Button>
                </li>
              ))}
              </ul>
              <WalletPicker detected={wallets} deeplink={{ purpose: "recover", returnPath: "/app/settings" }} />
            </div>
          )}
        </>
      )}
      {info && <Notice tone="info">{info}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
