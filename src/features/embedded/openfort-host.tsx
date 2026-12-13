"use client";

/**
 * Openfort (embedded wallets). Loaded only through a dynamic import from embedded-mount.tsx.
 *
 * Rules this file keeps:
 * - Login: Paydeck's Supabase session IS the login. Openfort runs in third party auth mode with the Supabase provider and
 *   the current Supabase access token. There is no second login. getAccessToken runs after Supabase sign-in and the Openfort
 *   session is ended when the Supabase session ends.
 * - Hooks only. OpenfortButton and every Openfort modal screen (Send, Add funds and the others) are never rendered or opened.
 *   tests/unit/openfort-no-ui.test.ts fails if they are imported anywhere.
 * - Sign-only: provider.signMessage and provider.signTransaction with the message bytes. Paydeck builds the transaction and
 *   submits it through its own server paths. Network fee sponsorship stays off (users pay their own fees).
 * - Recovery: passkey by default, password as the fallback. Automatic recovery is never configured, because its root of
 *   trust would be the auth token that Paydeck's server controls.
 * - connectOnLogin is false: a wallet is created only when the person chooses Create a wallet.
 * - A 402 or rate limit from Openfort shows one clear message. There is no automatic retry and no other signer.
 */
import { ChainTypeEnum, OpenfortProvider, RecoveryMethod, ThirdPartyOAuthProvider, useSignOut, useUser } from "@openfort/react";
import { useSolanaEmbeddedWallet } from "@openfort/react/solana";
import { useEffect, useMemo, useRef, useState } from "react";
import { attachEmbeddedSignature, EmbeddedTxError, planEmbeddedSigning, WRONG_SIGNER_TEXT } from "@/lib/wallet/embedded-tx";
import { classifyEmbeddedError, EmbeddedQuotaError } from "@/lib/embedded/errors";
import { detectPasskeyRecovery } from "@/lib/embedded/passkey-support";
import { browserClient } from "@/lib/supabase/browser";
import { notifyEmbeddedChanged, registerEmbeddedApi, type EmbeddedApi } from "./bridge";
import type { EmbeddedInfo } from "./info";
import { PasswordDialog, type PasswordPurpose } from "./password-dialog";

type Enabled = Extract<EmbeddedInfo, { enabled: true }>;

async function supabaseAccessToken(): Promise<string | null> {
  const { data } = await browserClient().auth.getSession();
  return data.session?.access_token ?? null;
}

export default function OpenfortHost({ info }: { info: Enabled }) {
  const walletConfig = useMemo(
    () => ({
      shieldPublishableKey: info.shieldPublishableKey,
      chainType: ChainTypeEnum.SVM,
      // Wallets are created and connected only through the calls below, never automatically after login.
      connectOnLogin: false,
      passkeyDisplayName: "Paydeck wallet",
      solana: {
        cluster: info.cluster,
        rpcUrls: { [info.cluster]: info.browserRpcUrl },
        commitment: "confirmed" as const,
        // Users pay their own network fees. No fee sponsorship.
        sponsorFees: false,
      },
    }),
    [info],
  );
  const thirdPartyAuth = useMemo(
    () => ({ provider: ThirdPartyOAuthProvider.SUPABASE, getAccessToken: supabaseAccessToken }),
    [],
  );
  return (
    <OpenfortProvider
      publishableKey={info.publishableKey}
      thirdPartyAuth={thirdPartyAuth}
      walletConfig={walletConfig}
      uiConfig={{ walletRecovery: { allowedMethods: [RecoveryMethod.PASSKEY, RecoveryMethod.PASSWORD], defaultMethod: RecoveryMethod.PASSKEY } }}
    >
      <Registrar />
    </OpenfortProvider>
  );
}

type PasswordRequest = { purpose: PasswordPurpose; resolve: (pw: string) => void; reject: (e: Error) => void };

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Registrar() {
  const { getAccessToken, isAuthenticated } = useUser();
  const { signOut } = useSignOut();
  const solana = useSolanaEmbeddedWallet();
  const [request, setRequest] = useState<PasswordRequest | null>(null);

  // The newest values are read through a ref so the registered API object stays stable.
  const live = useRef({ solana, isAuthenticated, getAccessToken, signOut });
  useEffect(() => {
    live.current = { solana, isAuthenticated, getAccessToken, signOut };
  });

  // Keep Openfort in step with the Supabase session (no Openfort login UI).
  useEffect(() => {
    const client = browserClient();
    let alive = true;
    void client.auth.getSession().then(({ data }) => {
      if (!alive) return;
      if (data.session) void live.current.getAccessToken().catch(() => undefined);
      else void live.current.signOut().catch(() => undefined);
    });
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session) void live.current.signOut().catch(() => undefined);
      else if (event === "SIGNED_IN") void live.current.getAccessToken().catch(() => undefined);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const api = useMemo<EmbeddedApi>(() => {
    async function waitFor<T>(read: () => T | null | false, ms: number, onTimeout: string): Promise<T> {
      const end = Date.now() + ms;
      for (;;) {
        const v = read();
        if (v) return v;
        if (Date.now() > end) throw new Error(onTimeout);
        await delay(100);
      }
    }

    /** Runs an Openfort call. A quota or rate limit stop becomes one clear error, and nothing is retried. */
    async function guard<T>(run: () => Promise<T>): Promise<T> {
      try {
        return await run();
      } catch (e) {
        if (e instanceof EmbeddedQuotaError) throw e;
        if (classifyEmbeddedError(e) === "quota") throw new EmbeddedQuotaError();
        throw e;
      }
    }

    function failIfQuota(result: { error?: unknown }): void {
      if (result.error) {
        if (classifyEmbeddedError(result.error) === "quota") throw new EmbeddedQuotaError();
        throw result.error instanceof Error ? result.error : new Error("The wallet request failed.");
      }
    }

    const askPassword = (purpose: PasswordPurpose) =>
      new Promise<string>((resolve, reject) => setRequest({ purpose, resolve, reject }));

    /** Waits for the Openfort session, then connects the wallet that matches `address` (recovering it if needed). */
    async function connected(address: string) {
      await waitFor(() => live.current.isAuthenticated, 20000, "Your Paydeck wallet could not sign in. Reload and try again.");
      await waitFor(() => (live.current.solana.status !== "fetching-wallets" ? true : null), 20000, "Your Paydeck wallet is still loading. Try again.");
      const ready = () => {
        const s = live.current.solana;
        return s.status === "connected" && s.address === address ? s.provider : null;
      };
      const already = ready();
      if (already) return already;
      const wallet = live.current.solana.wallets.find((w) => w.address === address);
      if (!wallet) throw new Error(WRONG_SIGNER_TEXT);
      const method = wallet.recoveryMethod;
      const password = method === RecoveryMethod.PASSWORD ? await askPassword("recover") : undefined;
      const res = await guard(() =>
        live.current.solana.setActive({ address, ...(method ? { recoveryMethod: method } : {}), ...(password ? { password } : {}) }),
      );
      failIfQuota(res);
      return waitFor(ready, 20000, "Your Paydeck wallet could not be unlocked. Try again.");
    }

    return {
      address: () => live.current.solana.wallets[0]?.address ?? null,
      recoveryMethod: () => {
        const m = live.current.solana.wallets[0]?.recoveryMethod;
        return m === RecoveryMethod.PASSKEY ? "passkey" : m === RecoveryMethod.PASSWORD ? "password" : null;
      },
      createWallet: async (opts) => {
        await waitFor(() => live.current.isAuthenticated, 20000, "Your Paydeck wallet could not sign in. Reload and try again.");
        await waitFor(() => (live.current.solana.status !== "fetching-wallets" ? true : null), 20000, "Your Paydeck wallet is still loading. Try again.");
        const existing = live.current.solana.wallets[0];
        if (existing) return existing.address;
        let usePassword = opts?.recovery === "password";
        if (!usePassword && (await detectPasskeyRecovery(window as never)) === "unsupported") usePassword = true;
        if (!usePassword) {
          const res = await guard(() => live.current.solana.create({ recoveryMethod: RecoveryMethod.PASSKEY }));
          if (!res.error) return res.account.address;
          // Only an explicit "this device cannot do passkey recovery" answer falls back to a password. Every other
          // failure, including a cancelled prompt, is shown to the person, who can retry or choose the password.
          if (classifyEmbeddedError(res.error) !== "passkey_unsupported") failIfQuota(res);
        }
        const password = await askPassword("create");
        const res = await guard(() => live.current.solana.create({ recoveryMethod: RecoveryMethod.PASSWORD, password }));
        failIfQuota(res);
        if (!res.account) throw new Error("The wallet was not created. Try again.");
        return res.account.address;
      },
      signMessage: async (address, message) => {
        const provider = await connected(address);
        return guard(() => provider.signMessage(message));
      },
      signTransaction: async (address, transactionBase64) => {
        let plan;
        try {
          plan = planEmbeddedSigning(transactionBase64, address);
        } catch (e) {
          if (e instanceof EmbeddedTxError) throw new Error(WRONG_SIGNER_TEXT);
          throw e;
        }
        const provider = await connected(address);
        // Sign-only: the message bytes go to Openfort, the signature comes back and is placed in the existing transaction.
        const { signature } = await guard(() => provider.signTransaction({ messageBytes: plan.messageBytes }));
        try {
          return attachEmbeddedSignature(plan, address, signature);
        } catch (e) {
          if (e instanceof EmbeddedTxError) throw new Error(WRONG_SIGNER_TEXT);
          throw e;
        }
      },
      exportKey: async (address) => {
        await connected(address);
        const res = await guard(() => live.current.solana.exportPrivateKey());
        failIfQuota(res);
        if (!res.privateKey) throw new Error("The key was not exported.");
        return res.privateKey;
      },
      signOut: async () => {
        await live.current.signOut();
      },
    };
  }, []);

  const usable = isAuthenticated;
  useEffect(() => {
    if (!usable) return;
    registerEmbeddedApi(api);
    return () => registerEmbeddedApi(null);
  }, [usable, api]);

  // The wallet list and state change after create, recovery and sign out. Screens that show them re-read.
  const stateKey = `${solana.status}:${solana.address ?? ""}:${solana.wallets.length}`;
  useEffect(() => {
    notifyEmbeddedChanged();
  }, [stateKey]);

  return request ? (
    <PasswordDialog
      purpose={request.purpose}
      onSubmit={(pw) => {
        request.resolve(pw);
        setRequest(null);
      }}
      onCancel={() => {
        request.reject(new Error("Cancelled. Nothing was signed."));
        setRequest(null);
      }}
    />
  ) : null;
}
