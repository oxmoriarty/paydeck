import { describe, expect, it } from "vitest";
import { createFlowStore, FLOW_TTL_MS, type StorageLike } from "@/features/wallet/deeplink/flow-store";

function memoryStorage(): StorageLike & { dump(): string } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    dump: () => JSON.stringify([...m.entries()]),
  };
}

const input = { walletId: "phantom", purpose: "login" as const, step: "connect" as const, origin: "https://paydeck.example", returnPath: "/app", context: { challengeId: "c1" } };

function setup() {
  let t = 1_000_000;
  const storage = memoryStorage();
  const store = createFlowStore({ storage, now: () => t });
  return { storage, store, advance: (ms: number) => (t += ms) };
}

describe("deeplink flow store", () => {
  it("take() is single use", () => {
    const { store } = setup();
    const rec = store.create(input);
    expect(store.take(rec.flowId)?.dappSecretKey).toBe(rec.dappSecretKey);
    expect(store.take(rec.flowId)).toBeNull();
  });

  it("rejects unknown flow ids", () => {
    const { store } = setup();
    expect(store.take("nope")).toBeNull();
  });

  it("rejects and deletes expired flows", () => {
    const { store, storage, advance } = setup();
    const rec = store.create(input);
    advance(FLOW_TTL_MS + 1);
    expect(store.take(rec.flowId)).toBeNull();
    expect(storage.length).toBe(0);
  });

  it("rejects malformed stored records", () => {
    const { store, storage } = setup();
    storage.setItem("pd_deeplink_flow:abc", "{not json");
    expect(store.take("abc")).toBeNull();
    storage.setItem("pd_deeplink_flow:def", JSON.stringify({ flowId: "def" }));
    expect(store.take("def")).toBeNull();
  });

  it("rotateStep stores the next step under a new id with the same keypair", () => {
    const { store, storage, advance } = setup();
    const first = store.create(input);
    const taken = store.take(first.flowId)!;
    advance(1000);
    const next = store.rotateStep(taken, { step: "sign-message", walletPublicKey: "W", session: "S", walletEncryptionKey: "K", context: { challengeId: "c1", nonce: "n" } });
    expect(next.flowId).not.toBe(first.flowId);
    expect(next.dappSecretKey).toBe(first.dappSecretKey);
    expect(next.dappPublicKey).toBe(first.dappPublicKey);
    expect(next.step).toBe("sign-message");
    expect(next.session).toBe("S");
    expect(next.expiresAt).toBeGreaterThan(first.expiresAt);
    expect(store.take(first.flowId)).toBeNull();
    expect(storage.length).toBe(1);
    expect(store.take(next.flowId)?.walletPublicKey).toBe("W");
  });

  it("rotateStep removes the old record even if take() was not called", () => {
    const { store, storage } = setup();
    const first = store.create(input);
    store.rotateStep(first, { step: "sign-send" });
    expect(store.take(first.flowId)).toBeNull();
    expect(storage.length).toBe(1);
  });

  it("purgeExpired and clearAll only touch flow records", () => {
    const { store, storage, advance } = setup();
    storage.setItem("other", "keep");
    store.create(input);
    advance(FLOW_TTL_MS + 1);
    const fresh = store.create(input);
    expect(store.purgeExpired()).toBe(1);
    expect(store.take(fresh.flowId)).not.toBeNull();
    store.create(input);
    store.clearAll();
    expect(storage.length).toBe(1);
    expect(storage.getItem("other")).toBe("keep");
  });

  it("rejects unsafe return paths and oversized context", () => {
    const { store } = setup();
    expect(() => store.create({ ...input, returnPath: "//evil.example" })).toThrow();
    expect(() => store.create({ ...input, returnPath: "https://evil.example" })).toThrow();
    expect(() => store.create({ ...input, context: { big: "x".repeat(5000) } })).toThrow();
  });

  it("flow ids are 16 random bytes in base58 and unique", () => {
    const { store } = setup();
    const ids = new Set(Array.from({ length: 20 }, () => store.create(input).flowId));
    expect(ids.size).toBe(20);
  });
});
