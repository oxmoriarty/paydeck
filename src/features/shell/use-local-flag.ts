"use client";

import { useCallback, useSyncExternalStore } from "react";

const EVENT = "paydeck:local-flag";
/** Used when storage is blocked, so the toggle still works until reload. */
const memory = new Map<string, boolean>();

/**
 * A true/false interface preference kept in localStorage (never sent anywhere). The server render and the
 * first client render both read `false`, so there is no hydration mismatch, then the saved value applies.
 */
export function useLocalFlag(key: string): [boolean, (next: boolean) => void] {
  const subscribe = useCallback((onChange: () => void) => {
    window.addEventListener(EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, []);
  const value = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key) === "1";
      } catch {
        return memory.get(key) ?? false;
      }
    },
    () => false,
  );
  const set = useCallback(
    (next: boolean) => {
      memory.set(key, next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // Storage can be blocked. The in-memory value keeps the toggle working until reload.
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}
