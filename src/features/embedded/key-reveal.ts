/**
 * The Reveal step for Export key. The key is not requested, held or rendered until the person taps Reveal. It is cleared on
 * Hide, on unmount or navigation (dispose), when the tab is hidden, and after `ttlMs`.
 */
export const KEY_VISIBLE_MS = 30_000;

export type KeyRevealDeps = {
  /** Fresh verification right before the export (the Paydeck passkey check when the person has it on). Throws to stop. */
  verify: () => Promise<void>;
  /** Exports the key (Openfort's own verification runs inside). */
  exportKey: () => Promise<string>;
  /** Called with the key to show, or null when nothing is shown. */
  onChange: (key: string | null) => void;
  ttlMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

export function createKeyReveal(deps: KeyRevealDeps) {
  const ttl = deps.ttlMs ?? KEY_VISIBLE_MS;
  const set = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clear = deps.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let generation = 0;
  let disposed = false;

  function hide() {
    generation += 1; // an export still in flight is discarded
    if (timer !== null) clear(timer);
    timer = null;
    deps.onChange(null);
  }

  async function reveal(): Promise<void> {
    if (disposed) return;
    hide();
    const mine = generation;
    await deps.verify();
    if (mine !== generation || disposed) return;
    const key = await deps.exportKey();
    if (mine !== generation || disposed) return;
    deps.onChange(key);
    timer = set(hide, ttl);
  }

  function dispose() {
    disposed = true;
    hide();
  }

  return { reveal, hide, dispose };
}

/**
 * Decides whether a Paydeck passkey confirmation is needed before the export. Fails closed: when the state cannot be read the
 * export stops, it is never skipped. `available: false` (feature hidden) or `enabled: false` means no confirmation is needed.
 */
export async function passkeyConfirmNeeded(fetchState: () => Promise<{ available?: boolean; enabled?: boolean } | null>): Promise<boolean> {
  const st = await fetchState().catch(() => null);
  if (!st) throw new Error("Could not check your passkey setting, so the key was not shown. Try again.");
  return Boolean(st.available && st.enabled);
}
