import { describe, expect, it } from "vitest";
import {
  SUPPORTED_WALLETS,
  buildMobileLink,
  filterApprovedWallets,
  findSupportedWallet,
  isMobileUserAgent,
  undetectedWallets,
} from "@/features/wallet/supported-wallets";

const w = (name: string) => ({ name });

describe("approved wallet filter", () => {
  it("excludes MetaMask and OKX Wallet", () => {
    expect(filterApprovedWallets([w("MetaMask"), w("OKX Wallet"), w("Phantom")]).map((x) => x.name)).toEqual(["Phantom"]);
  });

  it("accepts each approved wallet by its registered name", () => {
    for (const s of SUPPORTED_WALLETS) {
      for (const name of s.standardNames) expect(findSupportedWallet(name)?.id).toBe(s.id);
    }
    expect(filterApprovedWallets(["Phantom", "Solflare", "Backpack", "Trust", "Jupiter"].map(w))).toHaveLength(5);
  });

  it("rejects look-alike names (exact match only)", () => {
    for (const name of ["phantom", "Phantom Wallet Pro", "PhantomX", "Fake Phantom", "Solflare ", "Backpack2", "Trust Wallet Clone", ""]) {
      expect(filterApprovedWallets([w(name)])).toEqual([]);
    }
  });

  it("lists approved wallets that were not detected", () => {
    expect(undetectedWallets([w("Phantom"), w("MetaMask")]).map((s) => s.id)).toEqual(["solflare", "jupiter", "backpack", "trust"]);
    expect(undetectedWallets([])).toHaveLength(SUPPORTED_WALLETS.length);
    expect(undetectedWallets(SUPPORTED_WALLETS.map((s) => w(s.standardNames[0])))).toEqual([]);
  });
});

describe("mobile deep links", () => {
  const loc = { origin: "https://paydeck.example", pathname: "/signup", search: "?step=wallet&x=a b" };
  const get = (id: string) => SUPPORTED_WALLETS.find((s) => s.id === id)!;

  it("encodes the current page url and the origin as ref", () => {
    const page = encodeURIComponent("https://paydeck.example/signup?step=wallet&x=a b");
    const ref = encodeURIComponent("https://paydeck.example");
    expect(buildMobileLink(get("phantom"), loc)).toBe(`https://phantom.com/ul/browse/${page}?ref=${ref}`);
    expect(buildMobileLink(get("solflare"), loc)).toBe(`https://solflare.com/ul/v1/browse/${page}?ref=${ref}`);
    expect(buildMobileLink(get("backpack"), loc)).toBe(`https://backpack.app/ul/v1/browse/${page}?ref=${ref}`);
  });

  it("drops the hash and never injects extra url parts", () => {
    const link = buildMobileLink(get("phantom"), { ...loc, search: "?a=1&evil=https://x.test" })!;
    expect(link).not.toContain("&evil=");
    expect(link).toContain(encodeURIComponent("&evil=https://x.test"));
  });

  it("offers no link for wallets without a documented format, or for non-https origins", () => {
    expect(buildMobileLink(get("jupiter"), loc)).toBeNull();
    expect(buildMobileLink(get("trust"), loc)).toBeNull();
    expect(buildMobileLink(get("phantom"), { ...loc, origin: "http://localhost:3000" })).toBeNull();
  });

  it("detects mobile user agents", () => {
    expect(isMobileUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36")).toBe(true);
    expect(isMobileUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120")).toBe(false);
  });
});

describe("deeplink metadata", () => {
  const get = (id: string) => SUPPORTED_WALLETS.find((s) => s.id === id)!;

  it("catalog stays restricted to the five approved wallets", () => {
    expect(SUPPORTED_WALLETS.map((s) => s.id)).toEqual(["phantom", "solflare", "jupiter", "backpack", "trust"]);
  });

  it("only Phantom, Solflare and Backpack have deeplink metadata", () => {
    expect(SUPPORTED_WALLETS.filter((s) => s.deeplink).map((s) => s.id)).toEqual(["phantom", "solflare", "backpack"]);
    expect(get("jupiter").deeplink).toBeUndefined();
    expect(get("trust").deeplink).toBeUndefined();
  });

  it("uses the documented bases and key params", () => {
    expect(get("phantom").deeplink).toMatchObject({ base: "https://phantom.com/ul/v1", walletKeyParam: "phantom_encryption_public_key", supportsSignAndSend: false });
    expect(get("solflare").deeplink).toMatchObject({ base: "https://solflare.com/ul/v1", walletKeyParam: "solflare_encryption_public_key", supportsSignAndSend: true });
    expect(get("backpack").deeplink).toMatchObject({ base: "https://backpack.app/ul/v1", walletKeyParam: "wallet_encryption_public_key", supportsSignAndSend: true });
  });
});
