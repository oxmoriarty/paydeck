import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createKeyReveal, KEY_VISIBLE_MS, passkeyConfirmNeeded } from "@/features/embedded/key-reveal";

function harness(opts: { verify?: () => Promise<void>; exportKey?: () => Promise<string> } = {}) {
  const shown: Array<string | null> = [];
  const timers: Array<{ id: number; fn: () => void; ms: number; live: boolean }> = [];
  const calls: string[] = [];
  const r = createKeyReveal({
    verify: opts.verify ?? (async () => void calls.push("verify")),
    exportKey: opts.exportKey ?? (async () => (calls.push("export"), "SECRETKEY")),
    onChange: (k) => shown.push(k),
    setTimer: (fn, ms) => {
      const t = { id: timers.length, fn, ms, live: true };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id) => {
      timers[id as number].live = false;
    },
  });
  return { r, shown, timers, calls };
}

describe("Export key Reveal step", () => {
  it("shows the key for 30 seconds", () => {
    expect(KEY_VISIBLE_MS).toBe(30_000);
  });

  it("neither verifies nor exports before Reveal, and nothing is shown", () => {
    const h = harness();
    expect(h.calls).toEqual([]);
    expect(h.shown).toEqual([]);
  });

  it("verifies right before the export, then shows the key and starts a 30 second timer", async () => {
    const h = harness();
    await h.r.reveal();
    expect(h.calls).toEqual(["verify", "export"]);
    expect(h.shown.at(-1)).toBe("SECRETKEY");
    expect(h.timers.at(-1)?.ms).toBe(30_000);
  });

  it("verifies again on every Reveal", async () => {
    const h = harness();
    await h.r.reveal();
    h.r.hide();
    await h.r.reveal();
    expect(h.calls).toEqual(["verify", "export", "verify", "export"]);
  });

  it("does not export when verification fails", async () => {
    const h = harness({ verify: async () => Promise.reject(new Error("no")) });
    await expect(h.r.reveal()).rejects.toThrow("no");
    expect(h.shown.filter((k) => k !== null)).toEqual([]);
  });

  it("clears the key on Hide and cancels the timer", async () => {
    const h = harness();
    await h.r.reveal();
    h.r.hide();
    expect(h.shown.at(-1)).toBeNull();
    expect(h.timers.at(-1)?.live).toBe(false);
  });

  it("clears the key when the timer fires", async () => {
    const h = harness();
    await h.r.reveal();
    h.timers.at(-1)!.fn();
    expect(h.shown.at(-1)).toBeNull();
  });

  it("clears the key on unmount and drops an export still in flight", async () => {
    let release: (k: string) => void = () => {};
    const h = harness({ exportKey: () => new Promise<string>((res) => (release = res)) });
    const p = h.r.reveal();
    await Promise.resolve();
    await Promise.resolve();
    h.r.dispose();
    release("LATE");
    await p;
    expect(h.shown.filter((k) => k !== null)).toEqual([]);
    await h.r.reveal();
    expect(h.shown.filter((k) => k !== null)).toEqual([]);
  });
});

describe("Export key panel (source scan)", () => {
  const panel = readFileSync("src/features/embedded/embedded-wallet-panel.tsx", "utf8");
  it("renders the key only from state that is set after Reveal, and wires hide, tab hidden and unmount", () => {
    expect(panel).toContain("Reveal key");
    expect(panel).toContain("{exported !== null && (");
    expect(panel).toContain("visibilitychange");
    expect(panel).toContain("r.dispose()");
    expect(panel).toContain("/api/passkey/confirm");
  });
});

describe("passkeyConfirmNeeded fails closed", () => {
  it("throws when the state cannot be read, so the export does not proceed", async () => {
    await expect(passkeyConfirmNeeded(async () => null)).rejects.toThrow(/not shown/);
    await expect(
      passkeyConfirmNeeded(async () => {
        throw new Error("network");
      }),
    ).rejects.toThrow(/not shown/);
  });

  it("reveal does not export when the state fetch fails", async () => {
    const calls: string[] = [];
    const r = createKeyReveal({
      verify: async () => void (await passkeyConfirmNeeded(async () => null)),
      exportKey: async () => (calls.push("export"), "K"),
      onChange: () => {},
    });
    await expect(r.reveal()).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("needs confirmation only when available and enabled", async () => {
    expect(await passkeyConfirmNeeded(async () => ({ available: true, enabled: true }))).toBe(true);
    expect(await passkeyConfirmNeeded(async () => ({ available: true, enabled: false }))).toBe(false);
    expect(await passkeyConfirmNeeded(async () => ({ available: false, enabled: true }))).toBe(false);
  });
});
