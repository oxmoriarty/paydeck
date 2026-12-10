import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { buildSiwsMessage, isValidSolanaAddress, verifySiwsSignature } from "@/lib/solana/siws";
import {
  issueChallenge,
  nonceHash,
  verifyChallenge,
  type ChallengeRepo,
  type ChallengeRow,
} from "@/server/services/wallet-challenge";

const config = { domain: "paydeck.example", uri: "https://paydeck.example", secret: "test-secret-test-secret" };

// Test fixture keypairs only. Never real wallets.
function wallet() {
  const kp = nacl.sign.keyPair();
  return { kp, address: bs58.encode(kp.publicKey) };
}
function sign(kp: nacl.SignKeyPair, message: string) {
  return bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), kp.secretKey));
}

/** In memory repo with the same single use semantics as the SQL function. */
function fakeRepo(clock: () => Date = () => new Date()): ChallengeRepo & { rows: Map<string, ChallengeRow> } {
  const rows = new Map<string, ChallengeRow>();
  return {
    rows,
    async insert(row) {
      rows.set(row.id, { ...row, consumed_at: null });
    },
    async find(id) {
      return rows.get(id) ?? null;
    },
    async consume({ id, nonceHash: h, address, purpose }) {
      const r = rows.get(id);
      if (!r || r.consumed_at || r.nonce_hash !== h || r.wallet_address !== address || r.purpose !== purpose) return null;
      if (new Date(r.expires_at) <= clock()) return null;
      r.consumed_at = clock().toISOString();
      return { ...r };
    },
  };
}

describe("SIWS message", () => {
  it("contains domain, address, chain, nonce and expiry", () => {
    const issuedAt = new Date("2026-12-11T10:00:00.000Z");
    const msg = buildSiwsMessage({
      domain: "paydeck.example",
      uri: "https://paydeck.example",
      address: "Addr",
      purpose: "login",
      nonce: "abc",
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 300_000),
    });
    expect(msg).toContain("paydeck.example wants you to sign in with your Solana account:\nAddr");
    expect(msg).toContain("URI: https://paydeck.example");
    expect(msg).toContain("Chain ID: mainnet");
    expect(msg).toContain("Nonce: abc");
    expect(msg).toContain("Expiration Time: 2026-12-11T10:05:00.000Z");
  });
  it("validates addresses and signatures", () => {
    const w = wallet();
    expect(isValidSolanaAddress(w.address)).toBe(true);
    expect(isValidSolanaAddress("not-an-address")).toBe(false);
    expect(verifySiwsSignature("hello", sign(w.kp, "hello"), w.address)).toBe(true);
    expect(verifySiwsSignature("hello!", sign(w.kp, "hello"), w.address)).toBe(false);
    expect(verifySiwsSignature("hello", "garbage", w.address)).toBe(false);
  });
});

describe("wallet challenge lifecycle", () => {
  async function setup(purpose: "signup" | "login" = "login") {
    const w = wallet();
    const repo = fakeRepo();
    const c = await issueChallenge({ repo, config, address: w.address, purpose, userId: purpose === "signup" ? "user-1" : null });
    return { w, repo, c };
  }

  it("stores only a keyed hash of the nonce", async () => {
    const { repo, c } = await setup();
    const row = repo.rows.get(c.challengeId)!;
    expect(row.nonce_hash).toBe(nonceHash(config.secret, c.nonce));
    expect(JSON.stringify(row)).not.toContain(c.nonce);
  });

  it("accepts a valid signature once", async () => {
    const { w, repo, c } = await setup("signup");
    const args = { repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.kp, c.message) };
    const first = await verifyChallenge(args);
    expect(first.ok && first.challenge.user_id).toBe("user-1");
    expect((await verifyChallenge(args)).ok).toBe(false); // replay
  });

  it("rejects a signature from a different key", async () => {
    const { w, repo, c } = await setup();
    const other = wallet();
    const res = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(other.kp, c.message) });
    expect(res.ok).toBe(false);
  });

  it("rejects a signature over a different message", async () => {
    const { w, repo, c } = await setup();
    const res = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.kp, c.message + "x") });
    expect(res.ok).toBe(false);
  });

  it("rejects a wrong nonce", async () => {
    const { w, repo, c } = await setup();
    const res = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: "0".repeat(32), signature: sign(w.kp, c.message) });
    expect(res.ok).toBe(false);
  });

  it("rejects a challenge presented for another wallet", async () => {
    const { w, repo, c } = await setup();
    const other = wallet();
    const res = await verifyChallenge({ repo, config, address: other.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(other.kp, c.message) });
    expect(res.ok).toBe(false);
    // The legitimate holder can still use it because the failed attempt did not consume it.
    const ok = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.kp, c.message) });
    expect(ok.ok).toBe(true);
  });

  it("rejects an expired challenge", async () => {
    const { w, repo, c } = await setup();
    const later = new Date(Date.now() + 10 * 60_000);
    const res = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.kp, c.message), now: later });
    expect(res.ok).toBe(false);
  });

  it("rejects a challenge issued for a different domain", async () => {
    const { w, repo, c } = await setup();
    const res = await verifyChallenge({
      repo,
      config: { ...config, domain: "evil.example" },
      address: w.address,
      challengeId: c.challengeId,
      nonce: c.nonce,
      signature: sign(w.kp, c.message),
    });
    expect(res.ok).toBe(false);
  });

  it("rejects an unknown challenge id", async () => {
    const { w, repo, c } = await setup();
    const res = await verifyChallenge({ repo, config, address: w.address, challengeId: crypto.randomUUID(), nonce: c.nonce, signature: sign(w.kp, c.message) });
    expect(res.ok).toBe(false);
  });
});
