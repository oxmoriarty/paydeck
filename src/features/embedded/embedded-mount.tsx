"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { fetchEmbeddedInfo, type EmbeddedInfo } from "./info";

/**
 * The Openfort host is loaded with a dynamic import and only after the server says embedded wallets are enabled AND
 * this account has (or is creating) an embedded wallet. Accounts with an external wallet, and every deployment
 * without the Openfort variables, never download Openfort and never mount its provider, so they never count as Openfort users.
 */
const OpenfortHost = dynamic(() => import("./openfort-host"), { ssr: false });

// Several screens can ask for the host at once (for example Settings parts). Only the first one renders it, so there is
// never more than one Openfort provider on a page.
const claimants: string[] = [];
const claimListeners = new Set<() => void>();
const ownerSnapshot = () => claimants[0] ?? "";
function subscribeOwner(l: () => void) {
  claimListeners.add(l);
  return () => {
    claimListeners.delete(l);
  };
}
const emitOwner = () => claimListeners.forEach((l) => l());

/**
 * Mount on a screen that may sign with an embedded wallet.
 * `creating` is set by onboarding and Settings (switching to an embedded wallet): it loads Openfort for an account
 * that does not have an embedded wallet yet, because that person chose to create one.
 */
export function EmbeddedMount({ creating = false }: { creating?: boolean }) {
  const id = useId();
  const [info, setInfo] = useState<EmbeddedInfo>({ enabled: false });
  const owner = useSyncExternalStore(subscribeOwner, ownerSnapshot, () => "");
  const wanted = info.enabled && (creating || info.kind === "embedded");
  useEffect(() => {
    if (!wanted) return;
    claimants.push(id);
    emitOwner();
    return () => {
      const i = claimants.indexOf(id);
      if (i >= 0) claimants.splice(i, 1);
      emitOwner();
    };
  }, [wanted, id]);
  useEffect(() => {
    let live = true;
    void fetchEmbeddedInfo().then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);
  if (!info.enabled || !wanted || owner !== id) return null;
  return <OpenfortHost info={info} />;
}
