import bs58 from "bs58";
import nacl from "tweetnacl";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { issueChallenge, type ChallengeRepo, type ChallengeRow } from "@/server/services/wallet-challenge";
import {
  cancelRecovery,
  completeRecovery,
  recordEmailVerification,
  replaceWalletTwoSignature,
  requestRecovery,
  reviewRecovery,
  sweepDueRecoveries,
  type ChangeDeps,
  type Proof,
  type RecoveryDeps,
} from "@/server/services/wallet-change";
import type { SiwsPurpose } from "@/lib/solana/siws";
import { PaymentStore } from "@/lib/payments/store";
import { as, createDb } from "./db-harness";
import { newPayment, pgliteRpc, seedUsers } from "./payments-harness";
import { OTHER, PAYER, RECIPIENT } from "../fixtures/solana";

/** Real migrations on PGlite. Keypairs are throwaway test fixtures. Time is injected through `now`. */
const svc = { role: "service_role" } as const;
const config = { domain: "paydeck.example", uri: "https://paydeck.example", secret: "test-secret-test-secret" };
const HOUR = 3_600_000;
let db: PGlite;
let seq = 0;

type Kp = { k: nacl.SignKeyPair; address: string };
const kp = (): Kp => {
  const k = nacl.sign.keyPair();
  return { k, address: bs58.encode(k.publicKey) };
};
const sign = (w: Kp, m: string) => bs58.encode(nacl.sign.detached(new TextEncoder().encode(m), w.k.secretKey));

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
    throw new Error("consumed in SQL only");
  },
};

const notices: { kind: string; userId: string }[] = [];
const rpc = () => pgliteRpc(db);
const deps = (): ChangeDeps => ({ repo, config, rpc: rpc() });
const rdeps = (): RecoveryDeps => ({
  ...deps(),
  notify: async (kind, info) => {
    notices.push({ kind, userId: info.userId });
    return "not_configured";
  },
});

type User = { id: string; w: Kp; username: string };
async function makeUser(type: "personal" | "merchant"): Promise<User> {
  seq += 1;
  const id = `00000000-0000-4000-8000-00000000f${String(seq).padStart(3, "0")}`;
  const username = `wc_user_${seq}`;
  const w = kp();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${username}@example.test`]);
  await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ($1,$2,$2,$3)", [id, username, type]);
  if (type === "merchant") await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1,'Shop')", [id]);
  await as(db, svc, "insert into wallets (user_id, address, verified_at) values ($1,$2,now())", [id, w.address]);
  return { id, w, username };
}

async function proof(userId: string, signer: Kp, purpose: SiwsPurpose, opts: { address?: string; now?: Date } = {}): Promise<Proof> {
  const c = await issueChallenge({ repo, config, address: opts.address ?? signer.address, purpose, userId, now: opts.now });
  return { challengeId: c.challengeId, nonce: c.nonce, signature: sign(signer, c.message) };
}

const walletOf = async (id: string) => (await as<{ address: string }>(db, svc, "select address from wallets where user_id=$1", [id]))[0].address;
const consumed = async (id: string) => (await as<{ consumed_at: string | null }>(db, svc, "select consumed_at from wallet_challenges where id=$1", [id]))[0].consumed_at !== null;
const events = async (userId: string) => (await as<{ event_type: string }>(db, svc, "select event_type from audit_events where actor_user_id=$1 order by created_at, id", [userId])).map((e) => e.event_type);

async function replace(u: User, next: Kp, over: { old?: Proof; neu?: Proof; now?: Date } = {}) {
  return replaceWalletTwoSignature(deps(), {
    userId: u.id,
    currentAddress: await walletOf(u.id),
    newAddress: next.address,
    oldProof: over.old ?? (await proof(u.id, u.w, "wallet-replace-old")),
    newProof: over.neu ?? (await proof(u.id, next, "wallet-replace-new")),
    walletName: "Test",
    ipHash: "iphash",
    now: over.now,
  });
}

async function startRecovery(u: User, next: Kp, now: Date, opts: { verifyEmail?: boolean } = {}) {
  if (opts.verifyEmail !== false) await recordEmailVerification(rpc(), u.id, now);
  const p = await proof(u.id, next, "wallet-recovery", { now });
  return { p, r: await requestRecovery(rdeps(), { userId: u.id, newAddress: next.address, proof: p, ipHash: "iphash", now }) };
}

beforeAll(async () => {
  db = await createDb();
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
  await db.exec("create table if not exists auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null)");
});

const kindOf = async (id: string) => (await as<{ wallet_kind: string }>(db, svc, "select wallet_kind from wallets where user_id=$1", [id]))[0].wallet_kind;

describe("wallet kind (embedded wallets)", () => {
  it("an existing wallet is external, and an external to external replacement does not touch the kind", async () => {
    const u = await makeUser("personal");
    expect(await kindOf(u.id)).toBe("external");
    expect(await replace(u, kp())).toEqual({ ok: true });
    expect(await kindOf(u.id)).toBe("external");
  });

  it("replacing with an embedded wallet records the kind in the same step, and switching back clears it", async () => {
    const u = await makeUser("personal");
    const priv = kp();
    const r = await replaceWalletTwoSignature(deps(), {
      userId: u.id,
      currentAddress: await walletOf(u.id),
      newAddress: priv.address,
      oldProof: await proof(u.id, u.w, "wallet-replace-old"),
      newProof: await proof(u.id, priv, "wallet-replace-new"),
      walletName: "Paydeck wallet",
      ipHash: "iphash",
      newKind: "embedded",
    });
    expect(r).toEqual({ ok: true });
    expect(await kindOf(u.id)).toBe("embedded");
    const back = kp();
    const r2 = await replaceWalletTwoSignature(deps(), {
      userId: u.id,
      currentAddress: priv.address,
      newAddress: back.address,
      oldProof: await proof(u.id, priv, "wallet-replace-old"),
      newProof: await proof(u.id, back, "wallet-replace-new"),
      walletName: null,
      ipHash: "iphash",
      newKind: "external",
    });
    expect(r2).toEqual({ ok: true });
    expect(await kindOf(u.id)).toBe("external");
  });

  it("a failed embedded replacement leaves the wallet and kind alone", async () => {
    const u = await makeUser("personal");
    const priv = kp();
    const r = await replaceWalletTwoSignature(deps(), {
      userId: u.id,
      currentAddress: await walletOf(u.id),
      newAddress: priv.address,
      oldProof: await proof(u.id, kp(), "wallet-replace-old"),
      newProof: await proof(u.id, priv, "wallet-replace-new"),
      walletName: null,
      ipHash: "iphash",
      newKind: "embedded",
    });
    expect(r.ok).toBe(false);
    expect(await kindOf(u.id)).toBe("external");
    expect(await walletOf(u.id)).toBe(u.w.address);
  });
});

describe("normal replacement (two signatures)", () => {
  it("replaces the wallet when the current and the new wallet both sign, and spends both challenges", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const old = await proof(u.id, u.w, "wallet-replace-old");
    const neu = await proof(u.id, next, "wallet-replace-new");
    expect(await replace(u, next, { old, neu })).toEqual({ ok: true });
    expect(await walletOf(u.id)).toBe(next.address);
    expect(await consumed(old.challengeId)).toBe(true);
    expect(await consumed(neu.challengeId)).toBe(true);
    expect(await events(u.id)).toContain("wallet_replaced");
  });

  it("rejects a missing or invalid current wallet signature and leaves everything unspent", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const neu = await proof(u.id, next, "wallet-replace-new");
    const forged = await proof(u.id, u.w, "wallet-replace-old");
    forged.signature = sign(kp(), "forged");
    expect(await replace(u, next, { old: forged, neu })).toEqual({ ok: false, reason: "old_signature_invalid" });
    const missing = { challengeId: "00000000-0000-4000-8000-000000000999", nonce: "n".repeat(32), signature: forged.signature };
    expect(await replace(u, next, { old: missing, neu })).toEqual({ ok: false, reason: "old_signature_invalid" });
    // A new wallet signature alone is never enough, and the new wallet cannot sign the old wallet challenge.
    const swapped = await proof(u.id, next, "wallet-replace-old", { address: u.w.address });
    expect(await replace(u, next, { old: swapped, neu })).toEqual({ ok: false, reason: "old_signature_invalid" });
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await consumed(neu.challengeId)).toBe(false);
  });

  it("rejects an invalid new wallet signature", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const old = await proof(u.id, u.w, "wallet-replace-old");
    const bad = await proof(u.id, next, "wallet-replace-new");
    bad.signature = sign(kp(), "forged");
    expect(await replace(u, next, { old, neu: bad })).toEqual({ ok: false, reason: "new_signature_invalid" });
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await consumed(old.challengeId)).toBe(false);
    // The same wallet cannot sign both roles.
    const same = await replace(u, u.w);
    expect(same).toEqual({ ok: false, reason: "same_wallet" });
  });

  it("rejects expired, replayed and cross account challenges", async () => {
    const u = await makeUser("personal");
    const other = await makeUser("personal");
    const next = kp();

    const stale = new Date(Date.now() - 3_600_000);
    const expired = await proof(u.id, u.w, "wallet-replace-old", { now: stale });
    expect(await replace(u, next, { old: expired })).toEqual({ ok: false, reason: "old_signature_invalid" });
    const expiredNew = await proof(u.id, next, "wallet-replace-new", { now: stale });
    expect(await replace(u, next, { neu: expiredNew })).toEqual({ ok: false, reason: "new_signature_invalid" });

    // Challenges issued for another account cannot be used here, even with valid signatures.
    const foreignOld = await proof(other.id, other.w, "wallet-replace-old");
    expect(await replace(u, next, { old: foreignOld })).toEqual({ ok: false, reason: "old_signature_invalid" });
    const foreignNew = await proof(other.id, next, "wallet-replace-new");
    expect(await replace(u, next, { neu: foreignNew })).toEqual({ ok: false, reason: "new_signature_invalid" });

    const old = await proof(u.id, u.w, "wallet-replace-old");
    const neu = await proof(u.id, next, "wallet-replace-new");
    expect(await replace(u, next, { old, neu })).toEqual({ ok: true });
    // Replay of the same proofs, also towards a third wallet.
    const third = kp();
    expect(await replace(u, third, { old, neu }).then((r) => r.ok)).toBe(false);
    expect(await replace(u, next, { old, neu }).then((r) => r.ok)).toBe(false);
    expect(await walletOf(u.id)).toBe(next.address);
  });

  it("keeps wallet addresses unique and rolls back whole when the new wallet is taken", async () => {
    const u = await makeUser("personal");
    const other = await makeUser("personal");
    const old = await proof(u.id, u.w, "wallet-replace-old");
    const neu = await proof(u.id, other.w, "wallet-replace-new");
    expect(await replace(u, other.w, { old, neu })).toEqual({ ok: false, reason: "wallet_unavailable" });
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await walletOf(other.id)).toBe(other.w.address);
    expect(await consumed(old.challengeId)).toBe(false);
    expect(await consumed(neu.challengeId)).toBe(false);
    await expect(as(db, svc, "insert into wallets (user_id, address, verified_at) values ($1,$2,now())", [other.id, u.w.address])).rejects.toThrow();
  });
});

describe("lost wallet recovery", () => {
  it("only creates a pending request. The wallet changes after 48 hours, with audit, notices and session revocation", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const t0 = new Date();
    notices.length = 0;
    await db.query("insert into auth.sessions (user_id) values ($1), ($1)", [u.id]);

    const { p, r } = await startRecovery(u, next, t0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(new Date(r.completesAt).getTime() - t0.getTime()).toBe(48 * HOUR);
    expect(r.merchantReviewRequired).toBe(false);
    expect(r.notification).toBe("not_configured");
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await consumed(p.challengeId)).toBe(true);

    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: u.id, ipHash: "x", now: new Date(t0.getTime() + 47 * HOUR + 59 * 60_000) })).toEqual({ ok: false, reason: "cooldown_active" });
    expect(await walletOf(u.id)).toBe(u.w.address);

    const done = await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: u.id, ipHash: "x", now: new Date(t0.getTime() + 48 * HOUR) });
    expect(done).toEqual({ ok: true, notification: "not_configured" });
    expect(await walletOf(u.id)).toBe(next.address);
    expect(notices.map((n) => n.kind)).toEqual(["request", "completion"]);
    expect((await db.query("select 1 from auth.sessions where user_id=$1", [u.id])).rows).toHaveLength(0);
    const ev = await events(u.id);
    for (const e of ["wallet_recovery_requested", "wallet_recovery_approved", "wallet_recovery_completed"]) expect(ev).toContain(e);
    const row = await as<{ request_notification: string; completion_notification: string; status: string }>(db, svc, "select * from wallet_recovery_requests where id=$1", [r.requestId]);
    expect(row[0]).toMatchObject({ status: "completed", request_notification: "not_configured", completion_notification: "not_configured" });
  });

  it("stores a wrapped off-chain proof and re-verifies the same bytes at completion", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const t0 = new Date();
    await recordEmailVerification(rpc(), u.id, t0);
    const c = await issueChallenge({ repo, config, address: next.address, purpose: "wallet-recovery", userId: u.id, now: t0 });
    const wrapped = Uint8Array.from([0xff, ...new TextEncoder().encode("solana offchain"), 0, ...new Array(32).fill(7), 0, 1, ...next.k.publicKey, c.message.length & 0xff, c.message.length >> 8, ...new TextEncoder().encode(c.message)]);
    const p: Proof = { challengeId: c.challengeId, nonce: c.nonce, signature: bs58.encode(nacl.sign.detached(wrapped, next.k.secretKey)), signedMessage: Buffer.from(wrapped).toString("base64") };
    const r = await requestRecovery(rdeps(), { userId: u.id, newAddress: next.address, proof: p, ipHash: "iphash", now: t0 });
    if (!r.ok) throw new Error("request failed");
    const stored = await as<{ proof_message: string }>(db, svc, "select proof_message from wallet_recovery_requests where id=$1", [r.requestId]);
    expect(stored[0].proof_message).toBe(`offchain:${p.signedMessage}`);
    const done = await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: u.id, ipHash: "x", now: new Date(t0.getTime() + 48 * HOUR) });
    expect(done).toEqual({ ok: true, notification: "not_configured" });
    expect(await walletOf(u.id)).toBe(next.address);
  });

  it("can be cancelled during the cooldown, is then never completed, and allows a new request", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const t0 = new Date();
    const { r } = await startRecovery(u, next, t0);
    if (!r.ok) throw new Error("request failed");
    expect(await cancelRecovery(rpc(), { userId: u.id, requestId: r.requestId, ipHash: "x", now: t0 })).toBe(true);
    expect(await events(u.id)).toContain("wallet_recovery_cancelled");
    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: u.id, ipHash: "x", now: new Date(t0.getTime() + 49 * HOUR) })).toEqual({ ok: false, reason: "not_pending" });
    expect(await walletOf(u.id)).toBe(u.w.address);
    const again = await startRecovery(u, next, t0);
    expect(again.r.ok).toBe(true);
  });

  it("rejects a second simultaneous request and a request without email verification", async () => {
    const u = await makeUser("personal");
    const t0 = new Date();
    const first = await startRecovery(u, kp(), t0);
    expect(first.r.ok).toBe(true);
    const second = await startRecovery(u, kp(), t0);
    expect(second.r).toEqual({ ok: false, reason: "already_pending" });
    expect(await consumed(second.p.challengeId)).toBe(false);

    const v = await makeUser("personal");
    const noEmail = await startRecovery(v, kp(), t0, { verifyEmail: false });
    expect(noEmail.r).toEqual({ ok: false, reason: "email_not_verified" });
    expect(await consumed(noEmail.p.challengeId)).toBe(false);
    // The email proof is single use.
    expect((await startRecovery(v, kp(), t0)).r.ok).toBe(true);
  });

  it("rejects unauthorized recovery: other accounts, wrong wallet, wrong purpose, old email proof", async () => {
    const u = await makeUser("personal");
    const mallory = await makeUser("personal");
    const next = kp();
    const t0 = new Date();
    await recordEmailVerification(rpc(), mallory.id, t0);
    // Mallory presents a proof issued to the victim.
    const victimProof = await proof(u.id, next, "wallet-recovery", { now: t0 });
    expect(await requestRecovery(rdeps(), { userId: mallory.id, newAddress: next.address, proof: victimProof, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "proof_invalid" });
    // Wrong purpose.
    const wrongPurpose = await proof(mallory.id, next, "wallet-replace-new", { now: t0 });
    expect(await requestRecovery(rdeps(), { userId: mallory.id, newAddress: next.address, proof: wrongPurpose, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "proof_invalid" });
    // An address that belongs to another account.
    const taken = await proof(mallory.id, u.w, "wallet-recovery", { now: t0 });
    expect(await requestRecovery(rdeps(), { userId: mallory.id, newAddress: u.w.address, proof: taken, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "wallet_unavailable" });
    // An email check older than 15 minutes is not accepted.
    const stale = await makeUser("personal");
    await recordEmailVerification(rpc(), stale.id, new Date(t0.getTime() - HOUR));
    const p = await proof(stale.id, next, "wallet-recovery", { now: t0 });
    expect(await requestRecovery(rdeps(), { userId: stale.id, newAddress: next.address, proof: p, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "email_not_verified" });

    // Another user cannot cancel or complete the victim's request.
    const { r } = await startRecovery(u, next, t0);
    if (!r.ok) throw new Error("request failed");
    expect(await cancelRecovery(rpc(), { userId: mallory.id, requestId: r.requestId, ipHash: "x", now: t0 })).toBe(false);
    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: mallory.id, ipHash: "x", now: new Date(t0.getTime() + 49 * HOUR) })).toEqual({ ok: false, reason: "not_found" });
    expect(await walletOf(u.id)).toBe(u.w.address);
  });

  it("rejects completion when the stored ownership proof does not verify or the wallet changed meanwhile", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const t0 = new Date();
    const { r } = await startRecovery(u, next, t0);
    if (!r.ok) throw new Error("request failed");
    const due = new Date(t0.getTime() + 49 * HOUR);
    await db.query("alter table wallet_recovery_requests disable trigger all");
    await db.query("update wallet_recovery_requests set proof_signature = $2 where id = $1", [r.requestId, bs58.encode(new Uint8Array(64))]);
    await db.query("alter table wallet_recovery_requests enable trigger all");
    expect(await completeRecovery(rdeps(), { requestId: r.requestId, ipHash: "x", now: due })).toEqual({ ok: false, reason: "proof_invalid" });
    expect(await walletOf(u.id)).toBe(u.w.address);

    const v = await makeUser("personal");
    const nextV = kp();
    const started = await startRecovery(v, nextV, t0);
    if (!started.r.ok) throw new Error("request failed");
    expect(await replace(v, kp())).toMatchObject({ ok: true });
    expect(await completeRecovery(rdeps(), { requestId: started.r.requestId, ipHash: "x", now: due })).toEqual({ ok: false, reason: "wallet_changed" });
    expect((await as<{ status: string }>(db, svc, "select status from wallet_recovery_requests where id=$1", [started.r.requestId]))[0].status).toBe("rejected");
  });

  it("sweeps only due requests that need no open review", async () => {
    const u = await makeUser("personal");
    const t0 = new Date();
    const { r } = await startRecovery(u, kp(), t0);
    if (!r.ok) throw new Error("request failed");
    expect(await sweepDueRecoveries(rdeps(), { now: new Date(t0.getTime() + 24 * HOUR) })).toEqual({ completed: 0, skipped: 0, failed: 0 });
    const out = await sweepDueRecoveries(rdeps(), { now: new Date(t0.getTime() + 49 * HOUR) });
    expect(out.completed).toBeGreaterThanOrEqual(1);
  });
});

describe("merchant recovery review", () => {
  async function makeAdmin() {
    const a = await makeUser("personal");
    await as(db, svc, "insert into admin_users (user_id) values ($1)", [a.id]);
    return a;
  }

  it("needs an admin approval with evidence on top of the cooldown, and admins cannot move the wallet", async () => {
    const m = await makeUser("merchant");
    const admin = await makeAdmin();
    const next = kp();
    const t0 = new Date();
    const { r } = await startRecovery(m, next, t0);
    if (!r.ok) throw new Error("request failed");
    expect(r.merchantReviewRequired).toBe(true);
    const due = new Date(t0.getTime() + 49 * HOUR);

    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: m.id, ipHash: "x", now: due })).toEqual({ ok: false, reason: "review_required" });
    expect((await sweepDueRecoveries(rdeps(), { now: due })).completed).toBe(0);
    expect(await walletOf(m.id)).toBe(m.w.address);

    const base = { requestId: r.requestId, decision: "approved" as const, explanation: "Verified business ownership by video call", evidenceRefs: ["ticket-123"], now: t0 };
    // Not an admin, the merchant itself, and missing evidence are all refused.
    await expect(reviewRecovery(rpc(), { ...base, adminId: m.id })).rejects.toThrow();
    const nonAdmin = await makeUser("personal");
    await expect(reviewRecovery(rpc(), { ...base, adminId: nonAdmin.id })).rejects.toThrow();
    await expect(reviewRecovery(rpc(), { ...base, adminId: admin.id, evidenceRefs: [] })).rejects.toThrow();
    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: m.id, ipHash: "x", now: due })).toEqual({ ok: false, reason: "review_required" });

    expect(await reviewRecovery(rpc(), { ...base, adminId: admin.id })).toEqual({ ok: true, decision: "approved" });
    // Approval does not shorten the cooldown.
    const early = new Date(t0.getTime() + 2 * HOUR);
    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: m.id, ipHash: "x", now: early })).toEqual({ ok: false, reason: "cooldown_active" });
    expect((await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: m.id, ipHash: "x", now: due })).ok).toBe(true);
    expect(await walletOf(m.id)).toBe(next.address);
    expect(await events(admin.id)).toContain("wallet_recovery_review_approved");
    // The decision log is append only.
    await expect(as(db, svc, "update wallet_recovery_decisions set decision='rejected'")).rejects.toThrow();
    await expect(as(db, svc, "delete from wallet_recovery_decisions")).rejects.toThrow();
  });

  it("stops a rejected merchant request and blocks self review", async () => {
    const m = await makeUser("merchant");
    const admin = await makeAdmin();
    await as(db, svc, "insert into admin_users (user_id) values ($1)", [m.id]);
    const t0 = new Date();
    const { r } = await startRecovery(m, kp(), t0);
    if (!r.ok) throw new Error("request failed");
    const base = { requestId: r.requestId, explanation: "Evidence did not match the business", evidenceRefs: ["ticket-9"], now: t0 };
    expect(await reviewRecovery(rpc(), { ...base, adminId: m.id, decision: "approved" })).toEqual({ ok: false, reason: "own_request" });
    expect(await reviewRecovery(rpc(), { ...base, adminId: admin.id, decision: "rejected" })).toEqual({ ok: true, decision: "rejected" });
    expect(await completeRecovery(rdeps(), { requestId: r.requestId, actorUserId: m.id, ipHash: "x", now: new Date(t0.getTime() + 49 * HOUR) })).toEqual({ ok: false, reason: "not_pending" });
    expect(await walletOf(m.id)).toBe(m.w.address);
  });
});

describe("invariants after a wallet change", () => {
  it("keeps the username, resolves new invoices to the new wallet and keeps recipients of earlier payments", async () => {
    const m = await makeUser("merchant");
    const payments = new PaymentStore(pgliteRpc(db));
    const oldWallet = m.w.address;
    await as(db, svc, "insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at) values ('inv_wc_1', $1, 'Old', 1000, 'USD', 1000000, 990000, now() + interval '1 day')", [m.id]);
    await payments.createPayment(newPayment({ reference: "pay_wc_pending", recipient_user_id: m.id, recipient_wallet_address: oldWallet }));
    const snap = async () => as(db, svc, "select to_jsonb(p) as row from payments p where reference='pay_wc_pending'");
    const before = await snap();

    const next = kp();
    const t0 = new Date();
    const { r } = await startRecovery(m, next, t0);
    if (!r.ok) throw new Error("request failed");
    // While pending, nothing resolves to the new wallet.
    const resolve = async () => (await as<{ address: string }>(db, svc, "select w.address from profiles p join wallets w on w.user_id = p.id where p.username_normalized = $1", [m.username]))[0].address;
    expect(await resolve()).toBe(oldWallet);

    // Complete through the two signature path as well for the same account is not possible after wallet change:
    const admin = await makeUser("personal");
    await as(db, svc, "insert into admin_users (user_id) values ($1)", [admin.id]);
    await reviewRecovery(rpc(), { adminId: admin.id, requestId: r.requestId, decision: "approved", explanation: "Checked the evidence", evidenceRefs: ["case-1"], now: t0 });
    expect((await completeRecovery(rdeps(), { requestId: r.requestId, ipHash: "x", now: new Date(t0.getTime() + 49 * HOUR) })).ok).toBe(true);

    expect((await as<{ username: string }>(db, svc, "select username from profiles where id=$1", [m.id]))[0].username).toBe(m.username);
    expect(await resolve()).toBe(next.address);
    await as(db, svc, "insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at) values ('inv_wc_2', $1, 'New', 1000, 'USD', 1000000, 990000, now() + interval '1 day')", [m.id]);
    const wallets = await as<{ w: string }>(db, svc, "select invoice_json(i)->>'merchant_wallet' as w from invoices i where reference = 'inv_wc_2'");
    expect(wallets[0].w).toBe(next.address);
    expect(await snap()).toEqual(before);
    expect((await as<{ a: string }>(db, svc, "select recipient_wallet_address as a from payments where reference='pay_wc_pending'"))[0].a).toBe(oldWallet);
    // Old and new addresses stay recorded in the audit trail.
    const audit = await as<{ metadata: { old_address: string; new_address: string } }>(db, svc, "select metadata from audit_events where actor_user_id=$1 and event_type='wallet_recovery_completed'", [m.id]);
    expect(audit[0].metadata).toMatchObject({ old_address: oldWallet, new_address: next.address });
  });

  it("a pending invoice keeps its original recipient; new ones use the new wallet", async () => {
    const m = await makeUser("merchant");
    const oldWallet = m.w.address;
    const ins = (ref: string, status = "open") =>
      as(db, svc, "insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, status, expires_at) values ($1, $2, 'Pending', 1000, 'USD', 1000000, 990000, $3, now() + interval '1 day')", [ref, m.id, status]);
    const invWallet = async (ref: string) => (await as<{ w: string | null }>(db, svc, "select invoice_json(i)->>'merchant_wallet' as w from invoices i where reference = $1", [ref]))[0].w;
    await ins("inv_snap_old");
    await ins("inv_snap_draft", "draft");

    const next = kp();
    expect(await replace(m, next)).toEqual({ ok: true });
    expect(await walletOf(m.id)).toBe(next.address);

    await ins("inv_snap_new");
    expect(await invWallet("inv_snap_old")).toBe(oldWallet);
    expect(await invWallet("inv_snap_new")).toBe(next.address);

    // A draft has no snapshot until it is published, then it takes the wallet of that moment.
    expect((await as<{ s: string | null }>(db, svc, "select recipient_wallet_address as s from invoices where reference = 'inv_snap_draft'"))[0].s).toBeNull();
    await as(db, svc, "select public.publish_invoice('inv_snap_draft', $1, $2::jsonb)", [m.id, JSON.stringify({ settlement_target_usdc_base_units: "1000000", minimum_settlement_usdc_base_units: "990000", expires_at: new Date(Date.now() + 86_400_000).toISOString() })]);
    expect(await invWallet("inv_snap_draft")).toBe(next.address);

    // Payment orders for the old invoice must pay the original recipient. The new wallet is refused.
    const create = (ref: string, over: Record<string, unknown>) =>
      as<{ r: unknown }>(db, svc, "select public.create_payment($1::jsonb) as r", [JSON.stringify({ ...newPayment({ reference: ref, recipient_user_id: m.id }), ...over })]);
    const oldId = (await as<{ id: string }>(db, svc, "select id from invoices where reference = 'inv_snap_old'"))[0].id;
    await expect(create("pay_snap_bad", { invoice_id: oldId, recipient_wallet_address: next.address })).rejects.toThrow(/recipient/);
    await create("pay_snap_ok", { invoice_id: oldId, recipient_wallet_address: oldWallet });
    expect((await as<{ a: string }>(db, svc, "select recipient_wallet_address as a from payments where reference = 'pay_snap_ok'"))[0].a).toBe(oldWallet);

    // Nobody can edit the snapshot, and a client supplied value on insert is replaced by the trigger.
    await expect(as(db, svc, "update invoices set recipient_wallet_address = $1 where reference = 'inv_snap_old'", [next.address])).rejects.toThrow(/cannot change/);
    await as(db, svc, "insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at, recipient_wallet_address) values ('inv_snap_forged', $1, 'F', 1000, 'USD', 1000000, 990000, now() + interval '1 day', $2)", [m.id, oldWallet]);
    expect(await invWallet("inv_snap_forged")).toBe(next.address);
    // Username payments resolve to the new wallet.
    expect((await as<{ address: string }>(db, svc, "select w.address from profiles p join wallets w on w.user_id = p.id where p.username_normalized = $1", [m.username]))[0].address).toBe(next.address);
  });

  it("keeps the same guarantees after a normal replacement", async () => {
    const m = await makeUser("merchant");
    const payments = new PaymentStore(pgliteRpc(db));
    await payments.createPayment(newPayment({ reference: "pay_wc_norm", recipient_user_id: m.id, recipient_wallet_address: m.w.address }));
    const next = kp();
    expect(await replace(m, next)).toEqual({ ok: true });
    expect((await as<{ username: string }>(db, svc, "select username from profiles where id=$1", [m.id]))[0].username).toBe(m.username);
    expect((await as<{ a: string }>(db, svc, "select recipient_wallet_address as a from payments where reference='pay_wc_norm'"))[0].a).toBe(m.w.address);
    expect(await walletOf(m.id)).toBe(next.address);
  });

  it("has no direct path for clients or admins to set a wallet", async () => {
    const u = await makeUser("personal");
    for (const role of ["anon", "authenticated"] as const) {
      await expect(as(db, { role, userId: u.id }, "select public.complete_wallet_recovery($1)", ["00000000-0000-4000-8000-000000000999"])).rejects.toThrow();
      await expect(as(db, { role, userId: u.id }, "select * from wallet_recovery_requests")).rejects.toThrow();
    }
    await expect(as(db, svc, "update wallets set address = $1 where user_id = $2", [kp().address, u.id])).rejects.toThrow(/only through replace_wallet/);
  });
});
