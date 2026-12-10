import bs58 from "bs58";
import nacl from "tweetnacl";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { issueChallenge, nonceHash, verifyChallenge, type ChallengeRepo, type ChallengeRow } from "@/server/services/wallet-challenge";
import { as, createDb, expectDenied } from "./db-harness";
import { IDS, newPayment, pgliteRpc, seedUsers } from "./payments-harness";
import { PaymentStore } from "@/lib/payments/store";
import { PAYER, RECIPIENT, OTHER, sigOf } from "../fixtures/solana";

/** Real migrations on PGlite. Keypairs are test fixtures only. */
const svc = { role: "service_role" } as const;
const config = { domain: "paydeck.example", uri: "https://paydeck.example", secret: "test-secret-test-secret" };
let db: PGlite;

function kp() {
  const k = nacl.sign.keyPair();
  return { k, address: bs58.encode(k.publicKey) };
}
const sign = (k: nacl.SignKeyPair, m: string) => bs58.encode(nacl.sign.detached(new TextEncoder().encode(m), k.secretKey));

const repo: ChallengeRepo = {
  async insert(row) {
    await as(db, svc, `insert into wallet_challenges (id, wallet_address, nonce_hash, domain, purpose, user_id, expires_at, created_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8)`, [row.id, row.wallet_address, row.nonce_hash, row.domain, row.purpose, row.user_id, row.expires_at, row.created_at]);
  },
  async find(id) {
    const r = await as<ChallengeRow>(db, svc, "select id, wallet_address, nonce_hash, domain, purpose, user_id, expires_at::text, consumed_at::text, created_at::text from wallet_challenges where id=$1", [id]);
    const row = r[0];
    if (!row) return null;
    return { ...row, expires_at: new Date(row.expires_at + "Z").toISOString(), created_at: new Date(row.created_at + "Z").toISOString() };
  },
  async consume() {
    throw new Error("replacement challenges are consumed by replace_wallet");
  },
};

beforeAll(async () => {
  db = await createDb();
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
});

async function challengeFor(userId: string, address: string, now?: Date) {
  return issueChallenge({ repo, config, address, purpose: "wallet-replace-new", userId, now });
}

/**
 * The SQL function takes two challenges (current wallet and new wallet). Signature checks happen in the
 * service layer (see wallet-change.test.ts), so here the old wallet challenge is issued for the current address.
 */
async function replace(userId: string, c: { challengeId: string; nonce: string }, address: string) {
  const cur = (await as<{ address: string }>(db, svc, "select address from wallets where user_id=$1", [userId]))[0].address;
  const old = await issueChallenge({ repo, config, address: cur, purpose: "wallet-replace-old", userId });
  const rows = await as<{ r: { status: string } }>(
    db,
    svc,
    "select public.replace_wallet(p_user_id := $1, p_old_challenge_id := $2, p_old_nonce_hash := $3, p_new_challenge_id := $4, p_new_nonce_hash := $5, p_new_address := $6, p_wallet_name := 'Test', p_ip_hash := 'iphash') as r",
    [userId, old.challengeId, nonceHash(config.secret, old.nonce), c.challengeId, nonceHash(config.secret, c.nonce), address],
  );
  return rows[0].r.status;
}

const currentAddress = async (userId: string) => (await as<{ address: string }>(db, svc, "select address from wallets where user_id=$1", [userId]))[0].address;

async function fullFlow(userId: string, w = kp()) {
  const c = await challengeFor(userId, w.address);
  const v = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.k, c.message), deferConsumeFor: ["wallet-replace-new"] });
  return { c, v, w };
}

describe("wallet replacement", () => {
  it("replaces the wallet atomically, consumes the challenge and writes an audit row", async () => {
    const { c, v, w } = await fullFlow(IDS.other);
    expect(v.ok).toBe(true);
    expect(await replace(IDS.other, c, w.address)).toBe("replaced");
    expect(await currentAddress(IDS.other)).toBe(w.address);
    const ch = await as<{ consumed_at: string | null }>(db, svc, "select consumed_at from wallet_challenges where id=$1", [c.challengeId]);
    expect(ch[0].consumed_at).not.toBeNull();
    const audit = await as<{ metadata: { old_address: string; new_address: string } }>(db, svc, "select metadata from audit_events where event_type='wallet_replaced' and actor_user_id=$1", [IDS.other]);
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata.new_address).toBe(w.address);
  });

  it("rejects a reused challenge", async () => {
    const { c, w } = await fullFlow(IDS.other);
    expect(await replace(IDS.other, c, w.address)).toBe("replaced");
    const other = kp();
    // Same challenge again, even for the now-current address, cannot replace anything.
    expect(await replace(IDS.other, c, other.address)).toBe("challenge_invalid");
    expect(await replace(IDS.other, c, w.address)).toBe("same_wallet");
    expect(await currentAddress(IDS.other)).toBe(w.address);
  });

  it("rejects an invalid signature in verification", async () => {
    const w = kp();
    const c = await challengeFor(IDS.other, w.address);
    const bad = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(kp().k, c.message), deferConsumeFor: ["wallet-replace-new"] });
    expect(bad.ok).toBe(false);
    const wrongDomain = await verifyChallenge({ repo, config: { ...config, domain: "evil.example" }, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.k, c.message), deferConsumeFor: ["wallet-replace-new"] });
    expect(wrongDomain.ok).toBe(false);
    const wrongNonce = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: "x".repeat(32), signature: sign(w.k, c.message), deferConsumeFor: ["wallet-replace-new"] });
    expect(wrongNonce.ok).toBe(false);
  });

  it("rejects an expired challenge in verification and in SQL", async () => {
    const w = kp();
    const old = new Date(Date.now() - 3_600_000);
    const c = await challengeFor(IDS.other, w.address, old);
    const v = await verifyChallenge({ repo, config, address: w.address, challengeId: c.challengeId, nonce: c.nonce, signature: sign(w.k, c.message), deferConsumeFor: ["wallet-replace-new"] });
    expect(v.ok).toBe(false);
    const before = await currentAddress(IDS.other);
    expect(await replace(IDS.other, c, w.address)).toBe("challenge_invalid");
    expect(await currentAddress(IDS.other)).toBe(before);
  });

  it("rejects a wallet linked to another account and keeps the challenge unspent", async () => {
    const c = await challengeFor(IDS.other, PAYER);
    expect(await replace(IDS.other, c, PAYER)).toBe("wallet_unavailable");
    const ch = await as<{ consumed_at: string | null }>(db, svc, "select consumed_at from wallet_challenges where id=$1", [c.challengeId]);
    expect(ch[0].consumed_at).toBeNull();
  });

  it("rejects a challenge issued to a different account or for a different address", async () => {
    const a = kp();
    const b = kp();
    const c = await challengeFor(IDS.payer, a.address);
    const before = await currentAddress(IDS.other);
    expect(await replace(IDS.other, c, a.address)).toBe("challenge_invalid");
    expect(await replace(IDS.payer, c, b.address)).toBe("challenge_invalid");
    expect(await currentAddress(IDS.other)).toBe(before);
  });

  it("is not callable by client roles", async () => {
    const w = kp();
    const c = await challengeFor(IDS.other, w.address);
    for (const role of ["anon", "authenticated"] as const) {
      await expectDenied(
        as(db, { role, userId: IDS.other }, "select public.replace_wallet($1::uuid,$2::uuid,$3,$4::uuid,$5,$6)", [IDS.other, c.challengeId, nonceHash(config.secret, c.nonce), c.challengeId, nonceHash(config.secret, c.nonce), w.address]),
      );
    }
  });

  it("blocks direct update, insert and delete of wallets by clients", async () => {
    const w = kp();
    const me = { role: "authenticated", userId: IDS.other } as const;
    await expectDenied(as(db, me, "update wallets set address=$1 where user_id=$2", [w.address, IDS.other]));
    await expectDenied(as(db, me, "update wallets set user_id=$1 where user_id=$2", [IDS.payer, IDS.other]));
    await expectDenied(as(db, me, "delete from wallets where user_id=$1", [IDS.other]));
    await expectDenied(as(db, me, "insert into wallets (user_id, address, verified_at) values ($1,$2,now())", [IDS.other, w.address]));
    await expectDenied(as(db, me, "update profiles set account_type='merchant' where id=$1", [IDS.other]));
    await expectDenied(as(db, { role: "anon" }, "update wallets set address=$1", [w.address]));
  });

  it("blocks address changes outside replace_wallet even for service_role", async () => {
    const w = kp();
    await expect(as(db, svc, "update wallets set address=$1 where user_id=$2", [w.address, IDS.other])).rejects.toThrow(/only through replace_wallet/);
    await expect(as(db, svc, "update wallets set user_id=$1 where user_id=$2", [IDS.payer, IDS.other])).rejects.toThrow(/only through replace_wallet/);
    // Non address columns are still writable by the server.
    await as(db, svc, "update wallets set wallet_standard_name='Renamed' where user_id=$1", [IDS.other]);
  });

  it("leaves historical payment recipient snapshots unchanged", async () => {
    const payments = new PaymentStore(pgliteRpc(db));
    const oldWallet = await currentAddress(IDS.recipient);
    await payments.createPayment(newPayment({ reference: "pay_wr_hist", recipient_wallet_address: oldWallet }));
    await payments.recordSubmission("pay_wr_hist", sigOf(900));
    await payments.settle("pay_wr_hist", 5_000_000n);
    const snap = async () =>
      as(db, svc, "select to_jsonb(p) as row from payments p order by id");
    const before = await snap();
    expect(before.length).toBeGreaterThan(0);

    const { c, v, w } = await fullFlow(IDS.recipient);
    expect(v.ok).toBe(true);
    expect(await replace(IDS.recipient, c, w.address)).toBe("replaced");

    expect(await snap()).toEqual(before);
    const hist = await as<{ recipient_wallet_address: string }>(db, svc, "select recipient_wallet_address from payments where reference='pay_wr_hist'");
    expect(hist[0].recipient_wallet_address).toBe(oldWallet);
    expect(await currentAddress(IDS.recipient)).toBe(w.address);
  });
});
