"use client";

/**
 * Privy (embedded wallets). Loaded only through a dynamic import from embedded-mount.tsx.
 *
 * Login: Paydeck's Supabase session IS the login. Privy is configured (dashboard) with Paydeck's Supabase auth as a
 * JWT based identity provider, and this component hands Privy the Supabase access token through
 * useSubscribeToJwtAuthWithFlag. The Privy `login` method is never used, so there is no second login.
 */
import { PrivyProvider, useLinkAccount, useMfaEnrollment, usePrivy, useSubscribeToJwtAuthWithFlag, type PasskeyWithMetadata } from "@privy-io/react-auth";
import { useCreateWallet, useExportWallet, useSignAndSendTransaction, useSignMessage, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import bs58 from "bs58";
import { useEffect, useMemo, useRef, useState } from "react";
import { browserClient } from "@/lib/supabase/browser";
import { notifyEmbeddedChanged, registerEmbeddedApi, type EmbeddedApi } from "./bridge";

const CHAIN = "solana:mainnet" as const;
const NO_UI = { showWalletUIs: false } as const;

const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export default function PrivyHost({ appId, solanaRpcUrl }: { appId: string; solanaRpcUrl: string }) {
  const config = useMemo(
    () => ({
      appearance: { walletChainType: "solana-only" as const },
      // Wallets are created only when the person chooses Create a wallet. Signing shows no extra Privy screen.
      embeddedWallets: { showWalletUIs: false, solana: { createOnLogin: "off" as const } },
      solana: {
        rpcs: {
          "solana:mainnet": {
            rpc: createSolanaRpc(solanaRpcUrl),
            rpcSubscriptions: createSolanaRpcSubscriptions(solanaRpcUrl.replace("https://", "wss://")),
          },
        },
      },
    }),
    [solanaRpcUrl],
  );
  return (
    <PrivyProvider appId={appId} config={config}>
      <Registrar />
    </PrivyProvider>
  );
}

/** Keeps Privy's auth state in step with the Supabase session (no Privy login UI). */
function useSupabaseJwtSync() {
  const [state, setState] = useState<{ loading: boolean; authed: boolean }>({ loading: true, authed: false });
  useEffect(() => {
    const client = browserClient();
    let live = true;
    void client.auth.getSession().then(({ data }) => live && setState({ loading: false, authed: Boolean(data.session) }));
    const { data } = client.auth.onAuthStateChange((_event, session) => setState({ loading: false, authed: Boolean(session) }));
    return () => {
      live = false;
      data.subscription.unsubscribe();
    };
  }, []);
  useSubscribeToJwtAuthWithFlag({
    isAuthenticated: state.authed,
    isLoading: state.loading,
    getExternalJwt: async () => {
      const { data } = await browserClient().auth.getSession();
      return data.session?.access_token ?? undefined;
    },
  });
}

function Registrar() {
  useSupabaseJwtSync();
  const { ready, authenticated, user } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { createWallet } = useCreateWallet();
  const { signMessage } = useSignMessage();
  const { signTransaction } = useSignTransaction();
  const { signAndSendTransaction } = useSignAndSendTransaction();
  const { exportWallet } = useExportWallet();
  const { initEnrollmentWithPasskey, submitEnrollmentWithPasskey, unenrollWithPasskey } = useMfaEnrollment();
  const passkeyWaiter = useRef<((ids: string[]) => void) | null>(null);
  const { linkPasskey } = useLinkAccount({
    onSuccess: ({ user: updated }) => passkeyWaiter.current?.(passkeyIds(updated.linkedAccounts)),
    onError: () => passkeyWaiter.current?.([]),
  });

  // The latest values are read through a ref so the registered API object stays stable.
  const live = useRef({ wallets, user });
  useEffect(() => {
    live.current = { wallets, user };
  }, [wallets, user]);

  const api = useMemo<EmbeddedApi>(() => {
    const walletFor = (address: string) => {
      const w = live.current.wallets.find((x) => x.address === address);
      if (!w) throw new Error("This wallet is not available in your Paydeck wallet. Reload and try again.");
      return w;
    };
    return {
      address: () => live.current.wallets[0]?.address ?? null,
      createWallet: async () => {
        const { wallet } = await createWallet();
        return wallet.address;
      },
      signMessage: async (address, message) => {
        const { signature } = await signMessage({ message: new TextEncoder().encode(message), wallet: walletFor(address), options: { uiOptions: NO_UI } });
        return bs58.encode(signature);
      },
      signTransaction: async (address, transactionBase64) => {
        const { signedTransaction } = await signTransaction({
          transaction: toBytes(transactionBase64),
          wallet: walletFor(address),
          chain: CHAIN,
          options: { uiOptions: NO_UI },
        });
        return toBase64(signedTransaction);
      },
      signAndSend: async (address, transactionBase64) => {
        const { signature } = await signAndSendTransaction({
          transaction: toBytes(transactionBase64),
          wallet: walletFor(address),
          chain: CHAIN,
          options: { uiOptions: NO_UI },
        });
        return bs58.encode(signature);
      },
      exportWallet: async (address) => {
        await exportWallet({ address });
      },
      mfa: {
        passkeyEnrolled: () => Boolean(live.current.user?.mfaMethods?.includes("passkey")),
        enrollPasskey: async () => {
          let ids = passkeyIds(live.current.user?.linkedAccounts);
          if (ids.length === 0) {
            ids = await new Promise<string[]>((resolve) => {
              passkeyWaiter.current = resolve;
              linkPasskey({ name: "Paydeck wallet" });
            });
            passkeyWaiter.current = null;
          }
          if (ids.length === 0) throw new Error("A passkey was not created. Try again.");
          await initEnrollmentWithPasskey();
          await submitEnrollmentWithPasskey({ credentialIds: ids });
        },
        unenrollPasskey: async () => {
          await unenrollWithPasskey();
        },
      },
    };
  }, [createWallet, signMessage, signTransaction, signAndSendTransaction, exportWallet, initEnrollmentWithPasskey, submitEnrollmentWithPasskey, unenrollWithPasskey, linkPasskey]);

  const usable = ready && authenticated && walletsReady;
  useEffect(() => {
    if (!usable) return;
    registerEmbeddedApi(api);
    return () => registerEmbeddedApi(null);
  }, [usable, api]);

  // The passkey MFA state shown in Settings follows Privy's user object.
  const mfaKey = (user?.mfaMethods ?? []).join(",");
  useEffect(() => {
    notifyEmbeddedChanged();
  }, [mfaKey]);

  return null;
}

function passkeyIds(accounts: ReadonlyArray<{ type: string }> | undefined): string[] {
  return (accounts ?? []).filter((a): a is PasskeyWithMetadata => a.type === "passkey").map((a) => a.credentialId);
}
