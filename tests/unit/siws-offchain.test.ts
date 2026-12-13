import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { canonicalOffchainBytes, unwrapOffchainMessage, verifySiwsSignature } from "@/lib/solana/siws";
import { issueChallenge, verifyChallenge, type ChallengeRepo, type ChallengeRow } from "@/server/services/wallet-challenge";

const config = { domain: "paydeck.example", uri: "https://paydeck.example", secret: "test-secret-test-secret" };
const DOMAIN = Uint8Array.from([0xff, ...new TextEncoder().encode("solana offchain")]);
const text = (s: string) => new TextEncoder().encode(s);
const u16 = (n: number) => [n & 0xff, n >> 8];

/** Short header (no application domain). Not accepted: no wallet is known to produce it for this flow. */
const shortHeader = (message: string, format = 0) => Uint8Array.from([...DOMAIN, 0, format, ...u16(text(message).length), ...text(message)]);
/** Full version 0 header: domain, version 0, application domain, format, signer count, signers, u16 length, text. */
const fullHeader = (message: string, signers: Uint8Array[], app = new Uint8Array(32).fill(7)) =>
  Uint8Array.from([...DOMAIN, 0, ...app, 0, signers.length, ...signers.flatMap((s) => [...s]), ...u16(text(message).length), ...text(message)]);
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

function wallet() {
  const kp = nacl.sign.keyPair();
  return { kp, address: bs58.encode(kp.publicKey) };
}
const sign = (kp: nacl.SignKeyPair, bytes: Uint8Array) => bs58.encode(nacl.sign.detached(bytes, kp.secretKey));

function fakeRepo(): ChallengeRepo {
  const rows = new Map<string, ChallengeRow>();
  return {
    async insert(row) {
      rows.set(row.id, { ...row, consumed_at: null });
    },
    async find(id) {
      return rows.get(id) ?? null;
    },
    async consume({ id }) {
      const r = rows.get(id);
      if (!r || r.consumed_at) return null;
      r.consumed_at = new Date().toISOString();
      return { ...r };
    },
  };
}

describe("SIWS message formats (D-46)", () => {
  const w = wallet();
  const msg = "paydeck.example wants you to sign in with your Solana account:\nADDR\n\nNonce: abc";

  it("accepts the plain message with or without signedMessage", () => {
    const signature = sign(w.kp, text(msg));
    expect(verifySiwsSignature(msg, signature, w.address)).toBe(true);
    expect(verifySiwsSignature(msg, signature, w.address, b64(text(msg)))).toBe(true);
  });
  it("refuses the short off-chain layout", () => {
    const wrapped = shortHeader(msg);
    expect(unwrapOffchainMessage(wrapped)).toBeNull();
    expect(verifySiwsSignature(msg, sign(w.kp, wrapped), w.address, b64(wrapped))).toBe(false);
  });
  it("without signedMessage, also accepts the canonical wrapped form (deeplink wallets return only a signature)", () => {
    const wrapped = canonicalOffchainBytes(msg, w.address)!;
    expect(unwrapOffchainMessage(wrapped)).toEqual({ text: msg, signers: [w.address] });
    const signature = sign(w.kp, wrapped);
    expect(verifySiwsSignature(msg, signature, w.address)).toBe(true);
    expect(verifySiwsSignature(msg + "x", signature, w.address)).toBe(false);
    expect(verifySiwsSignature(msg, signature, wallet().address)).toBe(false);
  });
  it("accepts the full off-chain header only when it lists exactly this address as the signer", () => {
    const wrapped = fullHeader(msg, [w.kp.publicKey]);
    const signature = sign(w.kp, wrapped);
    expect(verifySiwsSignature(msg, signature, w.address, b64(wrapped))).toBe(true);
    const other = wallet();
    const wrongSigner = fullHeader(msg, [other.kp.publicKey]);
    expect(verifySiwsSignature(msg, sign(w.kp, wrongSigner), w.address, b64(wrongSigner))).toBe(false);
    const two = fullHeader(msg, [w.kp.publicKey, other.kp.publicKey]);
    expect(verifySiwsSignature(msg, sign(w.kp, two), w.address, b64(two))).toBe(false);
  });
  it("refuses a wrapped different text, a signature that does not cover the reported bytes, and trailing bytes", () => {
    const different = fullHeader(msg.replace("abc", "abd"), [w.kp.publicKey]);
    expect(verifySiwsSignature(msg, sign(w.kp, different), w.address, b64(different))).toBe(false);
    const wrapped = fullHeader(msg, [w.kp.publicKey]);
    expect(verifySiwsSignature(msg, sign(w.kp, text(msg)), w.address, b64(wrapped))).toBe(false);
    const trailing = Uint8Array.from([...wrapped, 0]);
    expect(unwrapOffchainMessage(trailing)).toBeNull();
    expect(verifySiwsSignature(msg, sign(w.kp, trailing), w.address, b64(trailing))).toBe(false);
    expect(verifySiwsSignature(msg, sign(w.kp, wrapped), w.address, "not base64!")).toBe(false);
  });
  it("a wrapped signature cannot be used for any other message", () => {
    const wrapped = fullHeader(msg, [w.kp.publicKey]);
    expect(verifySiwsSignature(msg + "x", sign(w.kp, wrapped), w.address, b64(wrapped))).toBe(false);
  });
});

describe("SIWS challenge with the off-chain header keeps every binding", () => {
  async function setup() {
    const w = wallet();
    const repo = fakeRepo();
    const c = await issueChallenge({ repo, config, address: w.address, purpose: "login", userId: null });
    const wrapped = fullHeader(c.message, [w.kp.publicKey]);
    return { w, repo, c, wrapped, signature: sign(w.kp, wrapped) };
  }
  it("verifies once", async () => {
    const { w, repo, c, wrapped, signature } = await setup();
    const args = { repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature, signedMessage: b64(wrapped) };
    expect((await verifyChallenge(args)).ok).toBe(true);
    expect((await verifyChallenge(args)).ok).toBe(false);
  });
  it("still rejects a wrong nonce, another domain, an expired challenge and another address", async () => {
    const { w, repo, c, wrapped, signature } = await setup();
    const base = { repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature, signedMessage: b64(wrapped) };
    expect((await verifyChallenge({ ...base, nonce: "0".repeat(32) })).ok).toBe(false);
    expect((await verifyChallenge({ ...base, config: { ...config, domain: "evil.example" } })).ok).toBe(false);
    expect((await verifyChallenge({ ...base, now: new Date(Date.now() + 10 * 60_000) })).ok).toBe(false);
    expect((await verifyChallenge({ ...base, address: wallet().address })).ok).toBe(false);
    expect((await verifyChallenge(base)).ok).toBe(true);
  });
});
