import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import {
  buildConnectUrl,
  buildSignAndSendUrl,
  buildSignMessageUrl,
  buildSignTransactionUrl,
  decryptResponse,
  deriveSharedSecret,
  encryptPayload,
  generateDappKeypair,
  parseConnectData,
  parseReturnParams,
  parseSignMessageData,
} from "@/features/wallet/deeplink/protocol";
import { buildRedirectLink, isSafeRelativePath, validateRedirectLink } from "@/features/wallet/deeplink/redirect";
import { SUPPORTED_WALLETS } from "@/features/wallet/supported-wallets";

const ORIGIN = "https://paydeck.example";
const FLOW = bs58.encode(new Uint8Array(16).fill(7));
const REDIRECT = buildRedirectLink(ORIGIN, FLOW, "production");
const wallet = (id: string) => SUPPORTED_WALLETS.find((s) => s.id === id)!.deeplink!;

/** The test plays the wallet: it holds its own box keypair and encrypts responses to the dapp. */
function simulateWallet(dappPublicKey: string) {
  const kp = nacl.box.keyPair();
  const shared = nacl.box.before(bs58.decode(dappPublicKey), kp.secretKey);
  return {
    publicKey: bs58.encode(kp.publicKey),
    respond(body: unknown) {
      const nonce = nacl.randomBytes(24);
      const box = nacl.box.after(new TextEncoder().encode(JSON.stringify(body)), nonce, shared);
      return { nonce: bs58.encode(nonce), data: bs58.encode(box) };
    },
    open(url: string) {
      const q = new URL(url).searchParams;
      const opened = nacl.box.open.after(bs58.decode(q.get("payload")!), bs58.decode(q.get("nonce")!), shared)!;
      return JSON.parse(new TextDecoder().decode(opened)) as Record<string, unknown>;
    },
  };
}

describe("deeplink protocol round trip", () => {
  const dapp = generateDappKeypair();
  const user = nacl.sign.keyPair();
  const userAddress = bs58.encode(user.publicKey);
  const phantom = simulateWallet(dapp.publicKey);
  const shared = deriveSharedSecret(phantom.publicKey, dapp.secretKey)!;

  it("connect URL uses the documented base and params", () => {
    const url = new URL(buildConnectUrl({ wallet: wallet("phantom"), dappPublicKey: dapp.publicKey, redirectLink: REDIRECT, pageOrigin: ORIGIN, nodeEnv: "production" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://phantom.com/ul/v1/connect");
    expect(url.searchParams.get("app_url")).toBe(ORIGIN);
    expect(url.searchParams.get("dapp_encryption_public_key")).toBe(dapp.publicKey);
    expect(url.searchParams.get("redirect_link")).toBe(REDIRECT);
    expect(url.searchParams.get("cluster")).toBe("mainnet-beta");
  });

  it("dapp decrypts connect data produced by the wallet", () => {
    const { nonce, data } = phantom.respond({ public_key: userAddress, session: "sess-1" });
    const out = decryptResponse(data, nonce, shared);
    expect(out.ok).toBe(true);
    expect(out.ok && parseConnectData(out.value)).toEqual({ publicKey: userAddress, session: "sess-1" });
  });

  it("wallet can read signMessage, signTransaction and signAndSend payloads", () => {
    const common = { dappPublicKey: dapp.publicKey, redirectLink: REDIRECT, pageOrigin: ORIGIN, nodeEnv: "production", sharedSecret: shared, session: "sess-1" };
    const msg = new TextEncoder().encode("hello");
    const m = phantom.open(buildSignMessageUrl({ ...common, wallet: wallet("phantom"), message: msg }));
    expect(m).toEqual({ message: bs58.encode(msg), display: "utf8", session: "sess-1" });
    const tx = new Uint8Array([1, 2, 3, 4]);
    const t = phantom.open(buildSignTransactionUrl({ ...common, wallet: wallet("phantom"), transaction: tx }));
    expect(t).toEqual({ transaction: bs58.encode(tx), session: "sess-1" });
    const s = phantom.open(buildSignAndSendUrl({ ...common, wallet: wallet("solflare"), transaction: tx }));
    expect(s.transaction).toBe(bs58.encode(tx));
    expect(buildSignAndSendUrl({ ...common, wallet: wallet("backpack"), transaction: tx })).toContain("https://backpack.app/ul/v1/signAndSendTransaction?");
  });

  it("refuses signAndSend for Phantom", () => {
    expect(() =>
      buildSignAndSendUrl({ wallet: wallet("phantom"), dappPublicKey: dapp.publicKey, redirectLink: REDIRECT, pageOrigin: ORIGIN, nodeEnv: "production", sharedSecret: shared, session: "s", transaction: new Uint8Array([1]) }),
    ).toThrow();
  });

  it("parses and verifies a signMessage response", () => {
    const msg = new TextEncoder().encode("sign in");
    const signature = bs58.encode(nacl.sign.detached(msg, user.secretKey));
    const { nonce, data } = phantom.respond({ signature });
    const out = decryptResponse(data, nonce, shared);
    const parsed = out.ok ? parseSignMessageData(out.value) : null;
    expect(parsed?.signature).toBe(signature);
    expect(nacl.sign.detached.verify(msg, bs58.decode(parsed!.signature), user.publicKey)).toBe(true);
  });

  it("rejects tampered ciphertext, wrong nonce length and wrong wallet key", () => {
    const { nonce, data } = phantom.respond({ public_key: userAddress, session: "s" });
    const bytes = bs58.decode(data);
    bytes[0] ^= 1;
    expect(decryptResponse(bs58.encode(bytes), nonce, shared)).toEqual({ ok: false, error: "decrypt-failed" });
    expect(decryptResponse(data, bs58.encode(new Uint8Array(12)), shared)).toEqual({ ok: false, error: "bad-nonce" });
    expect(decryptResponse(data, "not base58 !!", shared)).toEqual({ ok: false, error: "bad-nonce" });
    expect(decryptResponse("0OIl", nonce, shared)).toEqual({ ok: false, error: "bad-data" });
    const other = deriveSharedSecret(bs58.encode(nacl.box.keyPair().publicKey), dapp.secretKey)!;
    expect(decryptResponse(data, nonce, other)).toEqual({ ok: false, error: "decrypt-failed" });
  });

  it("rejects non-JSON plaintext and malformed connect data", () => {
    const nonce = nacl.randomBytes(24);
    const box = nacl.box.after(new TextEncoder().encode("not json"), nonce, shared);
    expect(decryptResponse(bs58.encode(box), bs58.encode(nonce), shared)).toEqual({ ok: false, error: "bad-json" });
    expect(parseConnectData({ public_key: "abc", session: "s" })).toBeNull();
    expect(parseConnectData({ public_key: userAddress })).toBeNull();
  });

  it("encryptPayload uses a fresh 24 byte nonce each call", () => {
    const a = encryptPayload({ x: 1 }, shared);
    const b = encryptPayload({ x: 1 }, shared);
    expect(bs58.decode(a.nonce)).toHaveLength(24);
    expect(a.nonce).not.toBe(b.nonce);
  });

  it("never puts the dapp secret key or shared secret in a built URL", () => {
    const common = { dappPublicKey: dapp.publicKey, redirectLink: REDIRECT, pageOrigin: ORIGIN, nodeEnv: "production", sharedSecret: shared, session: "sess-1" };
    const tx = new Uint8Array([9, 9]);
    const urls = [
      buildConnectUrl({ wallet: wallet("solflare"), dappPublicKey: dapp.publicKey, redirectLink: REDIRECT, pageOrigin: ORIGIN, nodeEnv: "production" }),
      buildSignMessageUrl({ ...common, wallet: wallet("phantom"), message: tx }),
      buildSignTransactionUrl({ ...common, wallet: wallet("phantom"), transaction: tx }),
      buildSignAndSendUrl({ ...common, wallet: wallet("solflare"), transaction: tx }),
    ];
    for (const u of urls) {
      expect(u).not.toContain(dapp.secretKey);
      expect(u).not.toContain(bs58.encode(shared));
      expect(u).not.toContain("secret");
      expect(u).not.toContain("sess-1");
    }
  });

  it("builders reject a bad redirect link", () => {
    expect(() => buildConnectUrl({ wallet: wallet("phantom"), dappPublicKey: dapp.publicKey, redirectLink: "http://paydeck.example/wallet/return", pageOrigin: ORIGIN, nodeEnv: "production" })).toThrow();
    expect(() => buildConnectUrl({ wallet: wallet("phantom"), dappPublicKey: "short", redirectLink: REDIRECT, pageOrigin: ORIGIN, nodeEnv: "production" })).toThrow();
  });
});

describe("return params", () => {
  const key = bs58.encode(nacl.box.keyPair().publicKey);
  const nonce = bs58.encode(new Uint8Array(24).fill(1));

  it("parses a connect approval", () => {
    const r = parseReturnParams(`pd_flow=${FLOW}&phantom_encryption_public_key=${key}&nonce=${nonce}&data=abc`, "phantom_encryption_public_key");
    expect(r).toEqual({ kind: "ok", flowId: FLOW, walletEncryptionKey: key, nonce, data: "abc" });
  });

  it("parses and sanitises errors", () => {
    const r = parseReturnParams(new URLSearchParams({ pd_flow: FLOW, errorCode: "4001", errorMessage: `User\n rejected\u0000 ${"x".repeat(500)}` }));
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.code).toBe("4001");
      expect(r.message).not.toMatch(/[\n\u0000]/);
      expect(r.message.length).toBeLessThanOrEqual(200);
    }
  });

  it("rejects unknown, duplicate, oversized params and wrong key param", () => {
    expect(parseReturnParams("nonce=a&data=b&evil=1")).toMatchObject({ kind: "invalid" });
    expect(parseReturnParams("nonce=a&nonce=b&data=b")).toMatchObject({ kind: "invalid" });
    expect(parseReturnParams(`nonce=a&data=${"a".repeat(40_000)}`)).toMatchObject({ kind: "invalid" });
    expect(parseReturnParams(`solflare_encryption_public_key=${key}&nonce=${nonce}&data=b`, "phantom_encryption_public_key")).toMatchObject({ kind: "invalid" });
    expect(parseReturnParams(`phantom_encryption_public_key=short&nonce=${nonce}&data=b`)).toMatchObject({ kind: "invalid" });
    expect(parseReturnParams("")).toMatchObject({ kind: "invalid" });
  });
});

describe("redirect validation", () => {
  it("accepts the https same-origin return route", () => {
    expect(validateRedirectLink(`${ORIGIN}/wallet/return?pd_flow=${FLOW}`, ORIGIN, "production").ok).toBe(true);
  });

  it("rejects http, other origins, other routes and fragments", () => {
    expect(validateRedirectLink("http://paydeck.example/wallet/return", "http://paydeck.example", "production").ok).toBe(false);
    expect(validateRedirectLink("https://evil.example/wallet/return", ORIGIN, "production").ok).toBe(false);
    expect(validateRedirectLink(`${ORIGIN}/other`, ORIGIN, "production").ok).toBe(false);
    expect(validateRedirectLink(`${ORIGIN}/wallet/return#x`, ORIGIN, "production").ok).toBe(false);
    expect(validateRedirectLink("https://user:pw@paydeck.example/wallet/return", ORIGIN, "production").ok).toBe(false);
    expect(validateRedirectLink("nonsense", ORIGIN, "production").ok).toBe(false);
  });

  it("allows http://localhost only outside production", () => {
    const l = "http://localhost:3000/wallet/return";
    expect(validateRedirectLink(l, "http://localhost:3000", "development").ok).toBe(true);
    expect(validateRedirectLink(l, "http://localhost:3000", "production").ok).toBe(false);
  });

  it("only accepts relative internal paths for the post flow destination", () => {
    for (const ok of ["/app/pay/1", "/", "/login?x=1"]) expect(isSafeRelativePath(ok)).toBe(true);
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "app/x", "", "/a\nb", "/a\\b", 5, null]) expect(isSafeRelativePath(bad)).toBe(false);
  });

  it("buildRedirectLink rejects a malformed flow id", () => {
    expect(() => buildRedirectLink(ORIGIN, "../x", "production")).toThrow();
  });
});
