"use client";

import { useSyncExternalStore } from "react";
import { embeddedVersion, getEmbeddedApi, subscribeEmbeddedApi, type EmbeddedApi } from "./bridge";

/** The registered embedded wallet API (null until Openfort has loaded) and a counter that changes when its state does. */
export function useEmbeddedApi(): { api: EmbeddedApi | null; version: number } {
  const version = useSyncExternalStore(subscribeEmbeddedApi, embeddedVersion, () => 0);
  return { api: getEmbeddedApi(), version };
}
