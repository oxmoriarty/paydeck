"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { fetchEmbeddedInfo, type EmbeddedInfo } from "./info";

/**
 * The Privy host is loaded with a dynamic import and only after the server says embedded wallets are enabled AND
 * this account has (or is creating) an embedded wallet. Accounts with an external wallet, and every deployment
 * without the Privy variables, never download Privy and never mount its provider, so they never count as Privy users.
 */
const PrivyHost = dynamic(() => import("./privy-host"), { ssr: false });

/**
 * Mount once on a screen that may sign with an embedded wallet.
 * `creating` is set by onboarding and Settings (switching to an embedded wallet): it loads Privy for an account
 * that does not have an embedded wallet yet, because that person chose to create one.
 */
export function EmbeddedMount({ creating = false }: { creating?: boolean }) {
  const [info, setInfo] = useState<EmbeddedInfo>({ enabled: false });
  useEffect(() => {
    let live = true;
    void fetchEmbeddedInfo().then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);
  if (!info.enabled) return null;
  if (!creating && info.kind !== "embedded") return null;
  return <PrivyHost appId={info.appId} solanaRpcUrl={info.solanaRpcUrl} />;
}
