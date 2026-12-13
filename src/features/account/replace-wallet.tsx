"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Wallet } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { embeddedErrorMessage } from "@/lib/embedded/errors";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { waitForEmbeddedApi, type EmbeddedApi } from "@/features/embedded/bridge";
import { browserProofStash, browserStorage } from "@/features/wallet/deeplink/start-flow";
import { saveRememberedWallet } from "@/features/wallet/remembered-wallet";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { connectWallet, listWallets, onWalletsChange, signChallengeProof, type SolanaWallet } from "@/features/wallet/wallet-standard";

async function postJson(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data } as { ok: boolean; data: Record<string, string> };
}

type Proof = { challengeId: string; nonce: string; signature: string; signedMessage?: string };

async function signFor(wallet: SolanaWallet, purpose: "wallet-replace-old" | "wallet-replace-new") {
  const { address, account } = await connectWallet(wallet);
  const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose });
  if (!challenge.ok) throw new Error(challenge.data.message ?? "Could not start verification.");
  const signed = await signChallengeProof(wallet, account, challenge.data.message);
  const proof: Proof = { challengeId: challenge.data.challengeId, nonce: challenge.data.nonce, ...signed };
  return { address, proof };
}

async function signForEmbedded(api: EmbeddedApi, address: string, purpose: "wallet-replace-old" | "wallet-replace-new") {
  const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose });
  if (!challenge.ok) throw new Error(challenge.data.message ?? "Could not start verification.");
  const signature = await api.signMessage(address, challenge.data.message);
  const proof: Proof = { challengeId: challenge.data.challengeId, nonce: challenge.data.nonce, signature };
  return { address, proof };
}

/**
 * `userId` binds the first signature (browser and wallet app return flows) to the signed in user.
 * `walletKind` is how the CURRENT wallet is held. `embeddedEnabled` is true when Create a wallet may be offered for the new wallet.
 */
export function ReplaceWallet({ userId, walletKind = "external", embeddedEnabled = false }: { userId: string; walletKind?: "external" | "embedded"; embeddedEnabled?: boolean }) {
  const router = useRouter();
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [oldProof, setOldProof] = useState<Proof | null>(null);
  const [creating, setCreating] = useState(false);
  const currentEmbedded = walletKind === "embedded";

  const refresh = useCallback(() => setWallets(listWallets()), []);
  useEffect(() => {
    // A first signature collected through the wallet app return flow is waiting for the new wallet.
    const t = setTimeout(() => {
      refresh();
      const held = browserProofStash()?.peek(userId);
      if (held) setOldProof(held);
    }, 0);
    const off = onWalletsChange(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refresh, userId]);

  async function step(wallet: SolanaWallet) {
    setError("");
    setDone(false);
    setBusy(wallet.name);
    try {
      if (!oldProof) {
        const { proof } = await signFor(wallet, "wallet-replace-old");
        setOldProof(proof);
      } else {
        const { address, proof } = await signFor(wallet, "wallet-replace-new");
        const res = await postJson("/api/wallet/replace", { newWalletAddress: address, old: oldProof, new: proof, walletName: wallet.name });
        if (!res.ok) throw new Error(res.data.message ?? "Wallet verification failed.");
        saveRememberedWallet(browserStorage(), { standardName: wallet.name, address, accountId: userId });
        setOldProof(null);
        browserProofStash()?.clear();
        setDone(true);
        router.refresh();
      }
    } catch (e) {
      setOldProof(null);
      browserProofStash()?.clear();
      setError(e instanceof Error && e.message ? e.message : "Wallet connection was cancelled or failed. Try again.");
    } finally {
      setBusy(null);
    }
  }

  // Paydeck wallet: signs the first message when it is the current wallet, or is created as the new wallet.
  async function stepEmbedded() {
    setError("");
    setDone(false);
    setBusy("embedded");
    if (oldProof && !currentEmbedded) setCreating(true);
    try {
      const api = await waitForEmbeddedApi(20000).catch(() => {
        throw new Error("We could not reach your Paydeck wallet. Try again.");
      });
      if (!oldProof) {
        const mine = api.address();
        if (!mine) throw new Error("Your Paydeck wallet is not available. Try again.");
        const { proof } = await signForEmbedded(api, mine, "wallet-replace-old");
        setOldProof(proof);
      } else {
        const address = api.address() ?? (await api.createWallet());
        const { proof } = await signForEmbedded(api, address, "wallet-replace-new");
        const res = await postJson("/api/wallet/replace", { newWalletAddress: address, old: oldProof, new: proof, walletName: "Paydeck wallet", newWalletKind: "embedded" });
        if (!res.ok) throw new Error(res.data.message ?? "Wallet verification failed.");
        setOldProof(null);
        browserProofStash()?.clear();
        setDone(true);
        router.refresh();
      }
    } catch (e) {
      setOldProof(null);
      browserProofStash()?.clear();
      setError(embeddedErrorMessage(e, "Wallet connection was cancelled or failed. Try again."));
    } finally {
      setBusy(null);
    }
  }

  const embeddedStepShown = oldProof ? embeddedEnabled && !currentEmbedded : currentEmbedded;

  return (
    <div className="space-y-3">
      {(creating || currentEmbedded) && <EmbeddedMount creating={creating} />}
      {currentEmbedded && (
        <Notice tone="info">
          Your current wallet is a Paydeck wallet. Move your funds out of it first (send them to your new wallet, or use Export key), because after
          the replacement Paydeck no longer shows it. Anything left in it stays in that wallet and can only be reached with its recovery passkey or password, or an exported key.
        </Notice>
      )}
      <p className="text-sm text-muted">
        Replacing your wallet takes two signatures and no fee. {oldProof ? "Step 2 of 2: connect and sign with the NEW wallet." : "Step 1 of 2: connect and sign with your CURRENT wallet."}{" "}
        Future payments go to the new wallet. Past payments, receipts and refunds keep the wallet they used. You must have signed in within the
        last 15 minutes.
      </p>
      {embeddedStepShown && (
        <Button variant="secondary" className="w-full justify-start" loading={busy === "embedded"} disabled={busy !== null} onClick={stepEmbedded}>
          {oldProof ? "Create a wallet" : "Current wallet: your Paydeck wallet"}
        </Button>
      )}
      {!oldProof && currentEmbedded ? null : wallets.length === 0 ? (
        <WalletPicker detected={wallets} deeplink={{ purpose: oldProof ? "replace-new" : "replace-old", returnPath: "/app/settings", context: { ownerId: userId } }} />
      ) : (
        <ul className="space-y-2">
          {wallets.map((w) => (
            <li key={w.name}>
              <Button variant="secondary" className="w-full justify-start" loading={busy === w.name} disabled={busy !== null} onClick={() => step(w)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {w.icon ? <img src={w.icon} alt="" className="size-5 rounded" /> : <Wallet className="size-5" aria-hidden />}
                {oldProof ? "New wallet: " : "Current wallet: "}
                {w.name}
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
