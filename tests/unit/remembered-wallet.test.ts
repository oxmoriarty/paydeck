import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StorageLike } from "@/features/wallet/deeplink/flow-store";
import {
  chooseSendRoute,
  clearRememberedWallet,
  readRememberedWalletId,
  REMEMBERED_WALLET_KEY,
  resolveRememberedWalletId,
  saveRememberedWallet,
} from "@/features/wallet/remembered-wallet";

function memoryStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

describe("chooseSendRoute", () => {
  it("remembered wallet with a deeplink flow goes direct on a phone", () => {
    for (const walletId of ["phantom", "solflare", "backpack"] as const) {
      expect(chooseSendRoute({ injectedWalletCount: 0, rememberedWalletId: walletId, mobile: true })).toEqual({ kind: "deeplink", walletId });
    }
  });
  it("nothing remembered shows the picker", () => {
    expect(chooseSendRoute({ injectedWalletCount: 0, rememberedWalletId: null, mobile: true })).toEqual({ kind: "picker", reason: "none-remembered" });
  });
  it("Jupiter Wallet and Trust Wallet have no deeplink flow and show the picker", () => {
    for (const walletId of ["jupiter", "trust"] as const) {
      expect(chooseSendRoute({ injectedWalletCount: 0, rememberedWalletId: walletId, mobile: true })).toEqual({ kind: "picker", reason: "no-deeplink" });
    }
  });
  it("an injected wallet wins over a remembered deeplink wallet", () => {
    expect(chooseSendRoute({ injectedWalletCount: 1, rememberedWalletId: "solflare", mobile: true })).toEqual({ kind: "injected" });
    expect(chooseSendRoute({ injectedWalletCount: 1, rememberedWalletId: null, mobile: false })).toEqual({ kind: "injected" });
  });
  it("a desktop browser without an extension shows the picker", () => {
    expect(chooseSendRoute({ injectedWalletCount: 0, rememberedWalletId: "solflare", mobile: false })).toEqual({ kind: "picker", reason: "not-mobile" });
  });
});

describe("remembered wallet record", () => {
  it("round trips and stores only non secret fields", () => {
    const s = memoryStorage();
    saveRememberedWallet(s, { standardName: "Solflare", address: "AddrA", accountId: "user-1" });
    expect(JSON.parse(s.getItem(REMEMBERED_WALLET_KEY)!)).toEqual({ walletId: "solflare", address: "AddrA", accountId: "user-1" });
    expect(readRememberedWalletId(s, "AddrA", "user-1")).toBe("solflare");
  });
  it("does not match another address or another account", () => {
    const s = memoryStorage();
    saveRememberedWallet(s, { walletId: "phantom", address: "AddrA", accountId: "user-1" });
    expect(readRememberedWalletId(s, "AddrB", "user-1")).toBeNull();
    expect(readRememberedWalletId(s, "AddrA", "user-2")).toBeNull();
  });
  it("a record saved without an account id matches by address", () => {
    const s = memoryStorage();
    saveRememberedWallet(s, { walletId: "backpack", address: "AddrA" });
    expect(readRememberedWalletId(s, "AddrA", "user-1")).toBe("backpack");
  });
  it("ignores unknown wallets, garbage and missing storage", () => {
    const s = memoryStorage();
    saveRememberedWallet(s, { standardName: "Evil Wallet", address: "AddrA" });
    expect(s.getItem(REMEMBERED_WALLET_KEY)).toBeNull();
    s.setItem(REMEMBERED_WALLET_KEY, "{not json");
    expect(readRememberedWalletId(s, "AddrA", null)).toBeNull();
    s.setItem(REMEMBERED_WALLET_KEY, JSON.stringify({ walletId: "nope", address: "AddrA", accountId: null }));
    expect(readRememberedWalletId(s, "AddrA", null)).toBeNull();
    expect(readRememberedWalletId(null, "AddrA", null)).toBeNull();
    expect(() => saveRememberedWallet(null, { walletId: "solflare", address: "AddrA" })).not.toThrow();
  });
  it("clears", () => {
    const s = memoryStorage();
    saveRememberedWallet(s, { walletId: "solflare", address: "AddrA" });
    clearRememberedWallet(s);
    expect(readRememberedWalletId(s, "AddrA", null)).toBeNull();
  });
  it("device record wins over the server stored name, which is the fallback", () => {
    expect(resolveRememberedWalletId("phantom", "Solflare")).toBe("phantom");
    expect(resolveRememberedWalletId(null, "Solflare")).toBe("solflare");
    expect(resolveRememberedWalletId(null, "Paydeck wallet")).toBeNull();
    expect(resolveRememberedWalletId(null, null)).toBeNull();
  });
});

describe("source level checks", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("Send opens the remembered wallet app from the tap and keeps the picker fallback", () => {
    const src = read("src/features/payments/checkout.tsx");
    expect(src).toContain("chooseSendRoute(");
    expect(src).toContain("startDeeplinkFlow(");
    expect(src).toContain("window.location.assign(url)");
    expect(src).toContain("Use a different wallet");
  });
  it("the remembered record never holds keys, sessions or signatures", () => {
    const src = read("src/features/wallet/remembered-wallet.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(src).not.toMatch(/dappSecretKey|session|signature|walletEncryptionKey/);
  });
  it("wallet sign in, link, replace and deeplink verification save the remembered wallet", () => {
    for (const p of ["src/features/auth/login-form.tsx", "src/features/onboarding/onboarding.tsx", "src/features/account/replace-wallet.tsx", "src/features/wallet/deeplink/use-deeplink-return.ts"]) {
      expect(read(p), p).toContain("saveRememberedWallet(");
    }
  });
  it("flow TTL for keys and sessions is unchanged at 10 minutes", () => {
    expect(read("src/features/wallet/deeplink/flow-store.ts")).toContain("export const FLOW_TTL_MS = 10 * 60 * 1000;");
  });
});
