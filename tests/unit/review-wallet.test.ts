import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { authorizedWalletIds, decideSigningWallet, needsPhantomRequote, REQUOTE_NOTICE, reviewedWalletStillValid, signerWalletIdForSend } from "@/features/wallet/review-wallet";

const ADDR = "VerifiedAddr1111111111111111111111111111111";
const OTHER = "OtherAddr11111111111111111111111111111111";
const w = (name: string, ...addresses: string[]) => ({ name, accounts: addresses.map((address) => ({ address })) });

describe("Review: which wallet signs, with no popup (D-49)", () => {
  it("exactly one wallet with the verified address authorized is chosen", () => {
    const injected = [w("Phantom"), w("Solflare", ADDR)];
    expect(authorizedWalletIds(injected, ADDR)).toEqual(["solflare"]);
    expect(decideSigningWallet({ injected, address: ADDR, rememberedId: "phantom" })).toEqual({ id: "solflare", source: "authorized" });
  });
  it("a wallet authorized for a different address does not count", () => {
    expect(authorizedWalletIds([w("Phantom", OTHER)], ADDR)).toEqual([]);
  });
  it("several authorized wallets fall back to the remembered wallet", () => {
    const injected = [w("Phantom", ADDR), w("Solflare", ADDR)];
    expect(decideSigningWallet({ injected, address: ADDR, rememberedId: "solflare" })).toEqual({ id: "solflare", source: "remembered" });
  });
  it("none authorized falls back to the remembered wallet while it is installed", () => {
    const injected = [w("Phantom"), w("Solflare")];
    expect(decideSigningWallet({ injected, address: ADDR, rememberedId: "phantom" })).toEqual({ id: "phantom", source: "remembered" });
  });
  it("a remembered wallet that is no longer installed is ignored", () => {
    expect(decideSigningWallet({ injected: [w("Phantom"), w("Solflare")], address: ADDR, rememberedId: "backpack" })).toEqual({ id: null, source: "none" });
  });
  it("nothing injected (phone) uses the remembered wallet", () => {
    expect(decideSigningWallet({ injected: [], address: ADDR, rememberedId: "phantom" })).toEqual({ id: "phantom", source: "remembered" });
    expect(decideSigningWallet({ injected: [], address: ADDR, rememberedId: null }).id).toBeNull();
  });
  it("several wallets and nothing remembered sends nothing, so the server uses the linked wallet name", () => {
    expect(decideSigningWallet({ injected: [w("Phantom"), w("Solflare")], address: ADDR, rememberedId: null })).toEqual({ id: null, source: "none" });
  });
  it("one injected wallet is the only possible signer", () => {
    expect(decideSigningWallet({ injected: [w("Phantom")], address: ADDR, rememberedId: null })).toEqual({ id: "phantom", source: "single" });
    expect(decideSigningWallet({ injected: [w("Unlisted")], address: ADDR, rememberedId: null }).id).toBeNull();
  });
  it("reads only the accounts list: no connect call exists in the module", () => {
    const src = readFileSync("src/features/wallet/review-wallet.ts", "utf8");
    expect(src).not.toMatch(/\.connect\(|standard:connect|silent/);
  });
});

describe("Send: the wallet chosen at Review", () => {
  const both = [w("Phantom", ADDR), w("Solflare")];
  it("is used while it still has the address authorized", () => {
    expect(reviewedWalletStillValid("phantom", both, ADDR)).toBe(true);
    expect(signerWalletIdForSend({ reviewedId: "phantom", injected: both, address: ADDR, rememberedId: "solflare" })).toBe("phantom");
  });
  it("is not used when it was uninstalled or lost the address, the decision is made again", () => {
    expect(reviewedWalletStillValid("phantom", [w("Solflare")], ADDR)).toBe(false);
    expect(reviewedWalletStillValid("phantom", [w("Phantom"), w("Solflare")], ADDR)).toBe(false);
    expect(signerWalletIdForSend({ reviewedId: "phantom", injected: [w("Solflare", ADDR)], address: ADDR, rememberedId: null })).toBe("solflare");
    expect(reviewedWalletStillValid(null, both, ADDR)).toBe(false);
  });
});

describe("Send: Phantom with a jupiterz order is re-quoted, not signed", () => {
  it("Phantom plus jupiterz needs a fresh order", () => {
    expect(needsPhantomRequote({ walletId: "phantom", router: "jupiterz", alreadyRequoted: false })).toBe(true);
  });
  it("Phantom plus metis, or any other router, signs normally", () => {
    for (const router of ["metis", "dflow", "okx", "iris", "paydeck-direct", null, undefined]) expect(needsPhantomRequote({ walletId: "phantom", router, alreadyRequoted: false })).toBe(false);
  });
  it("other wallets with jupiterz sign normally", () => {
    for (const walletId of ["solflare", "jupiter", "backpack", "trust", null] as const) expect(needsPhantomRequote({ walletId, router: "jupiterz", alreadyRequoted: false })).toBe(false);
  });
  it("a fresh order that still says jupiterz is not re-quoted again (no loop)", () => {
    expect(needsPhantomRequote({ walletId: "phantom", router: "jupiterz", alreadyRequoted: true })).toBe(false);
  });
  it("the notice text is exact", () => {
    expect(REQUOTE_NOTICE).toBe("The quote was updated for your wallet. Review it and press Send.");
  });
});

describe("checkout wiring (source level)", () => {
  const src = readFileSync("src/features/payments/checkout.tsx", "utf8");
  const send = src.slice(src.indexOf("async function signAndPay()"));
  it("Review decides the wallet from the verified address and sends it", () => {
    expect(src).toContain("decideSigningWallet({");
    expect(src).toContain("address: config.verifiedWallet");
    expect(src).toContain("...(signingWallet ? { signingWallet } : {})");
  });
  it("Send checks before any wallet is opened: before the deeplink and before findSignerForAddress", () => {
    const check = send.indexOf('needsPhantomRequote({ walletId, router: order.quote?.router');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(send.indexOf("chooseSendRoute("));
    expect(check).toBeLessThan(send.indexOf("startDeeplinkFlow("));
    expect(check).toBeLessThan(send.indexOf("findSignerForAddress("));
  });
  it("the post connect check runs before the wallet signs", () => {
    const post = send.indexOf("findSupportedWallet(connected.current.wallet.name)?.id");
    expect(post).toBeGreaterThan(send.indexOf("findSignerForAddress("));
    expect(post).toBeLessThan(send.indexOf("signOrderTransaction("));
  });
  it("a re-quote asks for phantom, returns without signing or submitting, and drops the old order on failure", () => {
    expect(send).toContain('await getQuote("phantom");\n            return;');
    expect(src).toContain("signingWallet = requoteFor");
    expect(src).toContain("idempotencyKey: crypto.randomUUID()");
    const fail = src.slice(src.indexOf("if (requoteFor) {\n        // The old order"));
    expect(fail.slice(0, 220)).toContain("setOrder(null)");
    expect(src).toContain("setNotice(REQUOTE_NOTICE)");
  });
  it("the fresh order replaces the old one with a new execute key", () => {
    const ok = src.slice(src.indexOf("executeKey.current = crypto.randomUUID();\n      setOrder(data);"));
    expect(ok.slice(0, 120)).toContain("setOrder(data)");
  });
});
