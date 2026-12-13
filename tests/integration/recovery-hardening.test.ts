import bs58 from "bs58";
import nacl from "tweetnacl";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";

/**
 * Recovery completion, the internal sweep route and the merchant recovery admin routes, run against the real
 * migrations on PGlite and the real route handlers. Time is injected (`now`) or expressed as offsets from the
 * real clock. Nothing waits.
 *
 * SESSION REVOCATION SCOPE: complete_wallet_recovery deletes rows from auth.sessions when that table exists.
 * These tests prove that branch with a stand in auth.sessions table. They do NOT verify that hosted Supabase
 * invalidates the access and refresh tokens of the deleted sessions. That is unverified until it is tried
 * against a real Supabase project (see paydeck-spec/TESTING.md).
 */
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

const h = vi.hoisted(() => ({
  db: null as unknown as PGlite,
  user: null as { id: string } | null,
  deps: null as null | (() => unknown),
}));

vi.mock("@/server/services/session", () => ({ currentUser: async () => h.user }));
vi.mock("@/server/payments", () => ({
  PaymentsNotConfigured: class extends Error {},
  supabaseRpc: (fn: string, args: Record<string, unknown>) => pgliteRpc(h.db)(fn, args),
}));
vi.mock("@/server/passkey/reset", () => ({
  ResetUnavailable: class extends Error {},
  passkeyResetDeps: () => ({ rpc: (fn: string, args: Record<string, unknown>) => pgliteRpc(h.db)(fn, args), notify: async () => "not_configured" }),
}));
vi.mock("@/server/wallet-change", () => ({ walletChangeDeps: () => h.deps!() }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));

import { GET as sweepGet, POST as sweepPost } from "@/app/api/internal/wallet-recovery/complete/route";
import { GET as adminList } from "@/app/api/admin/wallet-recovery/route";
import { POST as decide } from "@/app/api/admin/wallet-recovery/[id]/decision/route";
import { MemoryAdminLimitStore } from "@/lib/security/admin-rate-limit";
import { setAdminLimitStoreForTests } from "@/server/admin/guard";
import { issueChallenge, type ChallengeRepo, type ChallengeRow } from "@/server/services/wallet-challenge";
import {
  cancelRecovery,
  completeRecovery,
  recordEmailVerification,
  requestRecovery,
  reviewRecovery,
  sweepDueRecoveries,
  type ChangeDeps,
  type Proof,
  type RecoveryDeps,
} from "@/server/services/wallet-change";
import type { SiwsPurpose } from "@/lib/solana/siws";
import { as, createDb } from "./db-harness";
import { pgliteRpc } from "./payments-harness";

const svc = { role: "service_role" } as const;
const config = { domain: "paydeck.example", uri: "https://paydeck.example", secret: "test-secret-test-secret" };
const HOUR = 3_600_000;
const RECONCILE_SECRET = "r".repeat(32);
const CRON_SECRET = "c".repeat(32);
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

const rpc = () => pgliteRpc(db);
const baseDeps = (): ChangeDeps => ({ repo, config, rpc: rpc() });
const rdeps = (): RecoveryDeps => ({ ...baseDeps(), notify: async () => "not_configured" });

type User = { id: string; w: Kp };
async function makeUser(type: "personal" | "merchant"): Promise<User> {
  seq += 1;
  const id = `00000000-0000-4000-8000-00000000e${String(seq).padStart(3, "0")}`;
  const username = `rh_user_${seq}`;
  const w = kp();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${username}@example.test`]);
  await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ($1,$2,$2,$3)", [id, username, type]);
  if (type === "merchant") await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1,'Shop')", [id]);
  await as(db, svc, "insert into wallets (user_id, address, verified_at) values ($1,$2,now())", [id, w.address]);
  return { id, w };
}
async function makeAdmin(): Promise<User> {
  const a = await makeUser("personal");
  await as(db, svc, "insert into admin_users (user_id) values ($1)", [a.id]);
  return a;
}

async function proof(userId: string, signer: Kp, purpose: SiwsPurpose, now: Date): Promise<Proof> {
  const c = await issueChallenge({ repo, config, address: signer.address, purpose, userId, now });
  return { challengeId: c.challengeId, nonce: c.nonce, signature: sign(signer, c.message) };
}

/** Creates a pending request as of `now`. Returns the request id. */
async function startRecovery(u: User, next: Kp, now: Date): Promise<string> {
  await recordEmailVerification(rpc(), u.id, now);
  const p = await proof(u.id, next, "wallet-recovery", now);
  const r = await requestRecovery(rdeps(), { userId: u.id, newAddress: next.address, proof: p, ipHash: "iphash", now });
  if (!r.ok) throw new Error(`request failed: ${r.reason}`);
  return r.requestId;
}

const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const walletOf = async (id: string) => (await as<{ address: string }>(db, svc, "select address from wallets where user_id=$1", [id]))[0].address;
const reqRow = async (id: string) =>
  (await as<{ status: string; merchant_review_state: string; rejected_reason: string | null; completed_at: string | null }>(db, svc, "select status, merchant_review_state, rejected_reason, completed_at from wallet_recovery_requests where id=$1", [id]))[0];
const eventCount = async (userId: string, type: string) =>
  (await as(db, svc, "select 1 from audit_events where actor_user_id=$1 and event_type=$2", [userId, type])).length;
const sessionCount = async (userId: string) => (await db.query("select 1 from auth.sessions where user_id=$1", [userId])).rows.length;
const addSessions = (userId: string, n = 2) => db.query(`insert into auth.sessions (user_id) select $1 from generate_series(1, ${n})`, [userId]);
const completeAt = (id: string, now: Date, actor?: string) => completeRecovery(rdeps(), { requestId: id, actorUserId: actor, ipHash: "x", now });
const review = (admin: string, requestId: string, decision: "approved" | "rejected", now: Date) =>
  reviewRecovery(rpc(), { adminId: admin, requestId, decision, explanation: "Verified through a recorded call", evidenceRefs: ["ticket-1"], now });

async function failAuditInsert(eventType: string, userId: string) {
  await db.exec(`create or replace function test_fail_audit() returns trigger language plpgsql as $$
    begin
      if new.event_type = '${eventType}' and new.actor_user_id = '${userId}'::uuid then raise exception 'injected failure'; end if;
      return new;
    end $$;
    create trigger test_fail_audit before insert on audit_events for each row execute function test_fail_audit();`);
}
const clearFailure = () => db.exec("drop trigger if exists test_fail_audit on audit_events");

beforeAll(async () => {
  db = await createDb();
  h.db = db;
  await db.exec("create table if not exists auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null)");
});

beforeEach(() => {
  h.user = null;
  h.deps = () => rdeps();
  process.env.RECONCILE_SECRET = RECONCILE_SECRET;
  process.env.CRON_SECRET = CRON_SECRET;
  setAdminLimitStoreForTests(new MemoryAdminLimitStore());
  for (const k of ["READ", "MODIFY", "PREAUTH_IP"]) process.env[`ADMIN_RATE_LIMIT_${k}_PER_MIN`] = "1000";
});
afterEach(async () => {
  await clearFailure();
});

// ---------------------------------------------------------------------------------------------------------------
describe("recovery completion", () => {
  it("cannot complete before the 48 hour cooldown, not even one millisecond early, and changes nothing", async () => {
    const u = await makeUser("personal");
    const t0 = new Date("2026-03-01T10:00:00.000Z");
    const id = await startRecovery(u, kp(), t0);
    await addSessions(u.id);
    const early = new Date(t0.getTime() + 48 * HOUR - 1);
    expect(await completeAt(id, early, u.id)).toEqual({ ok: false, reason: "cooldown_active" });
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await reqRow(id)).toMatchObject({ status: "pending", completed_at: null });
    expect(await sessionCount(u.id)).toBe(2);
    expect(await eventCount(u.id, "wallet_recovery_approved")).toBe(0);
    expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(0);
  });

  it("completes an eligible personal recovery at the cooldown, with terminal state, wallet, audit and sessions", async () => {
    const u = await makeUser("personal");
    const bystander = await makeUser("personal");
    const next = kp();
    const t0 = new Date("2026-03-01T10:00:00.000Z");
    const id = await startRecovery(u, next, t0);
    await addSessions(u.id, 3);
    await addSessions(bystander.id, 2);
    const due = new Date(t0.getTime() + 48 * HOUR);

    expect(await completeAt(id, due, u.id)).toEqual({ ok: true, notification: "not_configured" });

    const w = (await as<{ address: string; verified_at: string; wallet_standard_name: string | null }>(db, svc, "select address, verified_at::text, wallet_standard_name from wallets where user_id=$1", [u.id]));
    expect(w).toHaveLength(1);
    expect(w[0].address).toBe(next.address);
    expect(new Date(w[0].verified_at + "Z").toISOString()).toBe(due.toISOString());
    expect(w[0].wallet_standard_name).toBeNull();
    const row = await reqRow(id);
    expect(row).toMatchObject({ status: "completed", rejected_reason: null });
    expect(new Date(row.completed_at! + "Z").toISOString()).toBe(due.toISOString());

    const approved = await as<{ metadata: Record<string, unknown> }>(db, svc, "select metadata from audit_events where actor_user_id=$1 and event_type='wallet_recovery_approved'", [u.id]);
    expect(approved).toHaveLength(1);
    expect(approved[0].metadata).toMatchObject({ request_id: id, basis: "cooldown" });
    const completed = await as<{ metadata: Record<string, unknown>; ip_hash: string }>(db, svc, "select metadata, ip_hash from audit_events where actor_user_id=$1 and event_type='wallet_recovery_completed'", [u.id]);
    expect(completed).toHaveLength(1);
    expect(completed[0].metadata).toMatchObject({ request_id: id, old_address: u.w.address, new_address: next.address, sessions_revoked: true });
    expect(completed[0].ip_hash).toBe("x");

    // Every session of this account is gone. Sessions of other accounts are untouched.
    expect(await sessionCount(u.id)).toBe(0);
    expect(await sessionCount(bystander.id)).toBe(2);
    expect(await walletOf(bystander.id)).toBe(bystander.w.address);
  });

  it("cannot complete a cancelled request", async () => {
    const u = await makeUser("personal");
    const t0 = ago(60);
    const id = await startRecovery(u, kp(), t0);
    expect(await cancelRecovery(rpc(), { userId: u.id, requestId: id, ipHash: "x", now: t0 })).toBe(true);
    expect(await completeAt(id, ago(1), u.id)).toEqual({ ok: false, reason: "not_pending" });
    expect(await reqRow(id)).toMatchObject({ status: "cancelled" });
    expect(await walletOf(u.id)).toBe(u.w.address);
  });

  it("cannot complete an already completed request a second time", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const id = await startRecovery(u, next, ago(60));
    expect((await completeAt(id, ago(1), u.id)).ok).toBe(true);
    await addSessions(u.id);
    expect(await completeAt(id, ago(0.5), u.id)).toEqual({ ok: false, reason: "not_pending" });
    expect(await walletOf(u.id)).toBe(next.address);
    expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(1);
    // The rejected second attempt revoked nothing and recorded nothing.
    expect(await sessionCount(u.id)).toBe(2);
  });

  it("cannot complete a rejected request (admin rejection and wallet changed)", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const t0 = ago(60);
    const adminRejected = await startRecovery(m, kp(), t0);
    expect(await review(admin.id, adminRejected, "rejected", t0)).toEqual({ ok: true, decision: "rejected" });
    expect(await completeAt(adminRejected, ago(1), m.id)).toEqual({ ok: false, reason: "not_pending" });
    expect(await reqRow(adminRejected)).toMatchObject({ status: "rejected", rejected_reason: "admin_rejected" });
    expect(await walletOf(m.id)).toBe(m.w.address);

    const p = await makeUser("personal");
    const taken = kp();
    const unavailable = await startRecovery(p, taken, t0);
    const squatter = await makeUser("personal");
    // Another account obtains the target address after the request was made.
    await db.exec("select set_config('paydeck.wallet_replace','on',false)");
    await db.query("update wallets set address=$2 where user_id=$1", [squatter.id, taken.address]);
    await db.exec("select set_config('paydeck.wallet_replace','off',false)");
    expect(await completeAt(unavailable, ago(1), p.id)).toEqual({ ok: false, reason: "wallet_unavailable" });
    expect(await completeAt(unavailable, ago(0.5), p.id)).toEqual({ ok: false, reason: "not_pending" });
    expect(await reqRow(unavailable)).toMatchObject({ status: "rejected", rejected_reason: "wallet_unavailable" });
    expect(await walletOf(p.id)).toBe(p.w.address);
    expect(await eventCount(p.id, "wallet_recovery_rejected")).toBe(1);
    expect(await eventCount(p.id, "wallet_recovery_completed")).toBe(0);
  });

  it("refuses an invalid or missing replacement wallet", async () => {
    const u = await makeUser("personal");
    const t0 = ago(60);
    const none = "00000000-0000-4000-8000-0000000fffff";
    expect(await completeAt(none, ago(1))).toEqual({ ok: false, reason: "not_found" });

    // The proof must sign the claimed replacement address. A proof for another address never starts a request.
    await recordEmailVerification(rpc(), u.id, t0);
    const other = kp();
    const wrong = await proof(u.id, other, "wallet-recovery", t0);
    expect(await requestRecovery(rdeps(), { userId: u.id, newAddress: kp().address, proof: wrong, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "proof_invalid" });
    expect(await requestRecovery(rdeps(), { userId: u.id, newAddress: "", proof: wrong, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "proof_invalid" });
    // The same address as the current wallet is not a replacement.
    const same = await proof(u.id, u.w, "wallet-recovery", t0);
    expect(await requestRecovery(rdeps(), { userId: u.id, newAddress: u.w.address, proof: same, ipHash: "x", now: t0 })).toEqual({ ok: false, reason: "same_wallet" });
    expect(await as(db, svc, "select 1 from wallet_recovery_requests where user_id=$1", [u.id])).toHaveLength(0);

    // A stored proof that no longer verifies blocks completion.
    const id = await startRecovery(u, kp(), t0);
    await db.query("alter table wallet_recovery_requests disable trigger all");
    await db.query("update wallet_recovery_requests set proof_signature=$2 where id=$1", [id, bs58.encode(new Uint8Array(64))]);
    await db.query("alter table wallet_recovery_requests enable trigger all");
    expect(await completeAt(id, ago(1), u.id)).toEqual({ ok: false, reason: "proof_invalid" });
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await reqRow(id)).toMatchObject({ status: "pending" });
  });

  it("rejects invalid state transitions in every decision function", async () => {
    const admin = await makeAdmin();
    const t0 = ago(60);
    const personal = await makeUser("personal");
    const pid = await startRecovery(personal, kp(), t0);
    // A personal request has no review step.
    expect(await review(admin.id, pid, "approved", t0)).toEqual({ ok: false, reason: "not_reviewable" });
    expect(await completeAt(pid, ago(1), personal.id)).toMatchObject({ ok: true });
    // Completed: cannot be cancelled, reviewed or completed.
    expect(await cancelRecovery(rpc(), { userId: personal.id, requestId: pid, ipHash: "x", now: ago(0.5) })).toBe(false);
    expect(await review(admin.id, pid, "rejected", t0)).toEqual({ ok: false, reason: "not_reviewable" });
    expect((await reqRow(pid)).status).toBe("completed");

    const merchant = await makeUser("merchant");
    const mid = await startRecovery(merchant, kp(), t0);
    expect(await cancelRecovery(rpc(), { userId: merchant.id, requestId: mid, ipHash: "x", now: t0 })).toBe(true);
    // Cancelled: cannot be reviewed again.
    expect(await review(admin.id, mid, "approved", t0)).toEqual({ ok: false, reason: "not_reviewable" });
    expect(await review(admin.id, "00000000-0000-4000-8000-0000000fffff", "approved", t0)).toEqual({ ok: false, reason: "not_found" });
    expect((await reqRow(mid)).status).toBe("cancelled");
    // An unknown decision value is not a transition.
    const m2 = await makeUser("merchant");
    const id2 = await startRecovery(m2, kp(), t0);
    const bad = await rpc()("review_wallet_recovery", { p_admin: admin.id, p_request_id: id2, p_decision: "maybe", p_explanation: "x".repeat(12), p_evidence: ["t-1"] });
    expect(bad).toMatchObject({ status: "invalid_decision" });
    expect(await reqRow(id2)).toMatchObject({ status: "pending", merchant_review_state: "pending" });
  });

  it("a database failure during completion leaves no partial state, and the retry succeeds", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const id = await startRecovery(u, next, ago(60));
    await addSessions(u.id, 2);
    // Fail on the last statement of the function, after the wallet update, request update and session delete.
    await failAuditInsert("wallet_recovery_completed", u.id);
    await expect(completeAt(id, ago(1), u.id)).rejects.toThrow();
    expect(await walletOf(u.id)).toBe(u.w.address);
    expect(await reqRow(id)).toMatchObject({ status: "pending", completed_at: null });
    expect(await sessionCount(u.id)).toBe(2);
    expect(await eventCount(u.id, "wallet_recovery_approved")).toBe(0);
    expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(0);
    // The wallet change flag did not leak out of the failed transaction: direct address updates stay blocked.
    await expect(as(db, svc, "update wallets set address=$2 where user_id=$1", [u.id, kp().address])).rejects.toThrow();

    await clearFailure();
    expect((await completeAt(id, ago(0.5), u.id)).ok).toBe(true);
    expect(await walletOf(u.id)).toBe(next.address);
    expect(await sessionCount(u.id)).toBe(0);
    expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
const sweepReq = (method: "POST" | "GET", auth?: string) =>
  new Request("https://app.example/api/internal/wallet-recovery/complete", { method, headers: auth === undefined ? {} : { authorization: auth } });
const bearer = (s: string) => `Bearer ${s}`;
const sweep = async (method: "POST" | "GET" = "POST") => {
  const res = await (method === "POST" ? sweepPost : sweepGet)(sweepReq(method, bearer(RECONCILE_SECRET)));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

/** Closes requests left pending by earlier tests so each sweep test starts from an empty due list. */
async function drain() {
  await db.query("update wallet_recovery_requests set status='cancelled' where status='pending'");
}

describe("internal sweep route", () => {
  beforeEach(drain);

  it("refuses missing and wrong credentials with 403 and a safe body, and does nothing", async () => {
    const u = await makeUser("personal");
    const id = await startRecovery(u, kp(), ago(60));
    for (const auth of [undefined, "", "Bearer ", bearer("wrong-secret-wrong-secret-wrong"), RECONCILE_SECRET, `Basic ${RECONCILE_SECRET}`, bearer(RECONCILE_SECRET + "x")]) {
      for (const method of ["POST", "GET"] as const) {
        const res = await (method === "POST" ? sweepPost : sweepGet)(sweepReq(method, auth));
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "forbidden", message: "You cannot do that." });
      }
    }
    expect((await reqRow(id)).status).toBe("pending");
    expect(await walletOf(u.id)).toBe(u.w.address);
  });

  it("is disabled when no strong secret is configured", async () => {
    process.env.RECONCILE_SECRET = "short";
    delete process.env.CRON_SECRET;
    expect((await sweepPost(sweepReq("POST", bearer("short")))).status).toBe(403);
    expect((await sweepPost(sweepReq("POST", "Bearer undefined"))).status).toBe(403);
    expect((await sweepPost(sweepReq("POST", "Bearer "))).status).toBe(403);
  });

  it("accepts the reconcile secret and the cron secret on POST and GET", async () => {
    for (const s of [RECONCILE_SECRET, CRON_SECRET]) {
      for (const method of ["POST", "GET"] as const) {
        const res = await (method === "POST" ? sweepPost : sweepGet)(sweepReq(method, bearer(s)));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ completed: 0, skipped: 0, failed: 0 });
      }
    }
  });

  it("returns zero counts when nothing is eligible", async () => {
    expect(await sweep()).toEqual({ status: 200, body: { completed: 0, skipped: 0, failed: 0 } });
  });

  it("completes one eligible personal request and exposes only counts", async () => {
    const u = await makeUser("personal");
    const next = kp();
    const id = await startRecovery(u, next, ago(49));
    await addSessions(u.id);
    const res = await sweepPost(sweepReq("POST", bearer(RECONCILE_SECRET)));
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ completed: 1, skipped: 0, failed: 0 });
    for (const secret of [u.id, next.address, u.w.address, id, RECONCILE_SECRET]) expect(text).not.toContain(secret);
    expect(await walletOf(u.id)).toBe(next.address);
    expect((await reqRow(id)).status).toBe("completed");
    expect(await sessionCount(u.id)).toBe(0);
    expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(1);
  });

  it("completes several eligible requests in one sweep", async () => {
    const users = await Promise.all([makeUser("personal"), makeUser("personal"), makeUser("personal")]);
    const nexts = users.map(() => kp());
    for (let i = 0; i < users.length; i++) await startRecovery(users[i], nexts[i], ago(50 + i));
    expect(await sweep("GET")).toEqual({ status: 200, body: { completed: 3, skipped: 0, failed: 0 } });
    for (let i = 0; i < users.length; i++) expect(await walletOf(users[i].id)).toBe(nexts[i].address);
  });

  it("ignores cancelled, completed and not yet due requests", async () => {
    const cancelled = await makeUser("personal");
    const done = await makeUser("personal");
    const fresh = await makeUser("personal");
    const cid = await startRecovery(cancelled, kp(), ago(60));
    await cancelRecovery(rpc(), { userId: cancelled.id, requestId: cid, ipHash: "x", now: ago(59) });
    const did = await startRecovery(done, kp(), ago(60));
    expect((await completeAt(did, ago(1), done.id)).ok).toBe(true);
    const doneWallet = await walletOf(done.id);
    const fid = await startRecovery(fresh, kp(), ago(47));
    expect(await sweep()).toEqual({ status: 200, body: { completed: 0, skipped: 0, failed: 0 } });
    expect((await reqRow(cid)).status).toBe("cancelled");
    expect((await reqRow(fid)).status).toBe("pending");
    expect(await walletOf(cancelled.id)).toBe(cancelled.w.address);
    expect(await walletOf(fresh.id)).toBe(fresh.w.address);
    expect(await walletOf(done.id)).toBe(doneWallet);
    expect(await eventCount(done.id, "wallet_recovery_completed")).toBe(1);
  });

  it("does not complete a merchant request that awaits admin approval, even after the cooldown", async () => {
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(60));
    expect(await sweep()).toEqual({ status: 200, body: { completed: 0, skipped: 0, failed: 0 } });
    expect(await reqRow(id)).toMatchObject({ status: "pending", merchant_review_state: "pending" });
    expect(await walletOf(m.id)).toBe(m.w.address);
    // Even the SQL function itself refuses.
    expect(await completeAt(id, new Date(), m.id)).toEqual({ ok: false, reason: "review_required" });
  });

  it("does not complete an approved merchant request that is still inside the cooldown", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(10));
    expect(await review(admin.id, id, "approved", ago(9))).toEqual({ ok: true, decision: "approved" });
    expect(await sweep()).toEqual({ status: 200, body: { completed: 0, skipped: 0, failed: 0 } });
    expect((await reqRow(id)).status).toBe("pending");
    expect(await walletOf(m.id)).toBe(m.w.address);
  });

  it("completes an approved merchant request after the cooldown, with the admin review basis in the audit", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const next = kp();
    const id = await startRecovery(m, next, ago(50));
    await review(admin.id, id, "approved", ago(40));
    expect(await sweep()).toEqual({ status: 200, body: { completed: 1, skipped: 0, failed: 0 } });
    expect(await walletOf(m.id)).toBe(next.address);
    const a = await as<{ metadata: Record<string, unknown> }>(db, svc, "select metadata from audit_events where actor_user_id=$1 and event_type='wallet_recovery_approved'", [m.id]);
    expect(a[0].metadata).toMatchObject({ basis: "cooldown_and_admin_review" });
  });

  it("repeated sweeps complete each request once", async () => {
    const u = await makeUser("personal");
    await startRecovery(u, kp(), ago(49));
    expect((await sweep()).body).toEqual({ completed: 1, skipped: 0, failed: 0 });
    expect((await sweep()).body).toEqual({ completed: 0, skipped: 0, failed: 0 });
    expect((await sweep("GET")).body).toEqual({ completed: 0, skipped: 0, failed: 0 });
    expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(1);
  });

  it("overlapping sweeps complete each request exactly once and never error", async () => {
    // PGlite serializes statements on one connection. Real cross connection races are in tests/pg-concurrency.
    const users = await Promise.all([makeUser("personal"), makeUser("personal"), makeUser("personal")]);
    const nexts = users.map(() => kp());
    for (let i = 0; i < users.length; i++) {
      await startRecovery(users[i], nexts[i], ago(49));
      await addSessions(users[i].id);
    }
    const results = await Promise.all([sweep(), sweep("GET"), sweep()]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.reduce((n, r) => n + Number(r.body.completed), 0)).toBe(3);
    for (let i = 0; i < users.length; i++) {
      expect(await walletOf(users[i].id)).toBe(nexts[i].address);
      expect(await eventCount(users[i].id, "wallet_recovery_completed")).toBe(1);
      expect(await eventCount(users[i].id, "wallet_recovery_approved")).toBe(1);
      expect(await sessionCount(users[i].id)).toBe(0);
    }
  });

  it("a request that cannot complete does not stop or corrupt unrelated requests", async () => {
    // Order: the broken request has the earliest completes_at, so a sweep that stopped on it would starve the rest.
    const bad = await makeUser("personal");
    const failing = await makeUser("personal");
    const good1 = await makeUser("personal");
    const good2 = await makeUser("personal");
    const g1 = kp();
    const g2 = kp();
    const badId = await startRecovery(bad, kp(), ago(80));
    const failId = await startRecovery(failing, kp(), ago(70));
    const id1 = await startRecovery(good1, g1, ago(60));
    const id2 = await startRecovery(good2, g2, ago(55));
    await addSessions(bad.id);
    await addSessions(failing.id);
    await addSessions(good1.id);
    // Stored proof of `bad` no longer verifies (skipped without a database call). `failing` raises a database error.
    await db.query("alter table wallet_recovery_requests disable trigger all");
    await db.query("update wallet_recovery_requests set proof_signature=$2 where id=$1", [badId, bs58.encode(new Uint8Array(64))]);
    await db.query("alter table wallet_recovery_requests enable trigger all");
    await failAuditInsert("wallet_recovery_completed", failing.id);

    const res = await sweep();
    expect(res).toEqual({ status: 500, body: { completed: 2, skipped: 2, failed: 1 } });
    expect(await walletOf(good1.id)).toBe(g1.address);
    expect(await walletOf(good2.id)).toBe(g2.address);
    expect(await sessionCount(good1.id)).toBe(0);
    // Failed requests are exactly as before: pending, wallet unchanged, sessions kept, no audit rows.
    for (const [u, id] of [[bad, badId], [failing, failId]] as const) {
      expect((await reqRow(id)).status).toBe("pending");
      expect(await walletOf(u.id)).toBe(u.w.address);
      expect(await sessionCount(u.id)).toBe(2);
      expect(await eventCount(u.id, "wallet_recovery_completed")).toBe(0);
      expect(await eventCount(u.id, "wallet_recovery_approved")).toBe(0);
    }
    expect((await reqRow(id1)).status).toBe("completed");
    expect((await reqRow(id2)).status).toBe("completed");
    // The recoverable failure is retried by the next sweep.
    await clearFailure();
    expect((await sweep()).body).toEqual({ completed: 1, skipped: 1, failed: 0 });
    expect((await reqRow(failId)).status).toBe("completed");
  });

  it("returns 500 with the failure count when every completion fails, so the scheduled job turns red", async () => {
    const u = await makeUser("personal");
    const id = await startRecovery(u, kp(), ago(60));
    await failAuditInsert("wallet_recovery_completed", u.id);
    const res = await sweepPost(sweepReq("POST", bearer(RECONCILE_SECRET)));
    await clearFailure();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ completed: 0, skipped: 1, failed: 1 });
    expect((await reqRow(id)).status).toBe("pending");
    expect((await sweep()).body).toEqual({ completed: 1, skipped: 0, failed: 0 });
  });

  it("returns a plain 500 without internals when the sweep cannot read the due list", async () => {
    h.deps = () => ({ ...rdeps(), rpc: async () => { throw new Error("db password=hunter2 host=internal"); } });
    const res = await sweepPost(sweepReq("POST", bearer(RECONCILE_SECRET)));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "server_error", message: "Something went wrong. Try again." });
    expect(text).not.toMatch(/hunter2|internal|password/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
const decisionReq = (body: unknown, origin = "https://app.example") =>
  new Request("https://app.example/api/admin/wallet-recovery/x/decision", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const good = { decision: "approved", explanation: "Verified business ownership by video call", evidenceRefs: ["ticket-123"] };
const decideReq = async (id: string, body: unknown = good) => {
  const res = await decide(decisionReq(body), { params: Promise.resolve({ id }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const decisionRows = async (id: string) => (await as(db, svc, "select 1 from wallet_recovery_decisions where request_id=$1", [id])).length;

describe("merchant recovery admin routes", () => {
  beforeEach(drain);

  it("answers 404 to anonymous users and non admins on every route and records nothing", async () => {
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(5));
    for (const user of [null, { id: m.id }, { id: (await makeUser("personal")).id }]) {
      h.user = user;
      expect((await adminList(new Request("https://app.example/api/admin/wallet-recovery"))).status).toBe(404);
      expect((await decideReq(id)).status).toBe(404);
    }
    expect(await decisionRows(id)).toBe(0);
    expect(await reqRow(id)).toMatchObject({ status: "pending", merchant_review_state: "pending" });
  });

  it("lets an admin list the pending merchant requests without proof data", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(5));
    h.user = { id: admin.id };
    const res = await adminList(new Request("https://app.example/api/admin/wallet-recovery"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect((JSON.parse(text).requests as { id: string }[]).map((r) => r.id)).toContain(id);
    expect(text).not.toMatch(/proof_signature|proof_message/);
  });

  it("approves an eligible request: decision and audit recorded, wallet not moved, cooldown kept", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(5));
    h.user = { id: admin.id };
    expect(await decideReq(id)).toEqual({ status: 200, body: { ok: true, decision: "approved" } });
    expect(await reqRow(id)).toMatchObject({ status: "pending", merchant_review_state: "approved" });
    expect(await walletOf(m.id)).toBe(m.w.address);
    const d = await as<{ admin_user_id: string; decision: string; explanation: string; evidence_refs: string[] }>(db, svc, "select admin_user_id, decision, explanation, evidence_refs from wallet_recovery_decisions where request_id=$1", [id]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ admin_user_id: admin.id, decision: "approved", explanation: good.explanation, evidence_refs: ["ticket-123"] });
    expect(await eventCount(admin.id, "wallet_recovery_review_approved")).toBe(1);
    // Approval does not shorten the cooldown, and the sweep does not take it early.
    expect((await sweep()).body).toEqual({ completed: 0, skipped: 0, failed: 0 });
  });

  it("rejects an eligible request: terminal state, audit recorded, never completes", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(60));
    h.user = { id: admin.id };
    expect(await decideReq(id, { ...good, decision: "rejected", explanation: "Evidence does not match the business" })).toEqual({ status: 200, body: { ok: true, decision: "rejected" } });
    expect(await reqRow(id)).toMatchObject({ status: "rejected", merchant_review_state: "rejected", rejected_reason: "admin_rejected" });
    expect(await eventCount(admin.id, "wallet_recovery_review_rejected")).toBe(1);
    expect((await sweep()).body).toEqual({ completed: 0, skipped: 0, failed: 0 });
    expect(await completeAt(id, new Date(), m.id)).toEqual({ ok: false, reason: "not_pending" });
    expect(await walletOf(m.id)).toBe(m.w.address);
  });

  it("refuses self approval and self rejection with 409 and records nothing", async () => {
    const admin = await makeAdmin();
    // The admin is also a merchant account that lost its wallet.
    await as(db, svc, "update profiles set account_type='merchant' where id=$1", [admin.id]);
    await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1,'Own')", [admin.id]);
    const id = await startRecovery(admin, kp(), ago(60));
    h.user = { id: admin.id };
    for (const decision of ["approved", "rejected"]) {
      expect(await decideReq(id, { ...good, decision })).toMatchObject({ status: 409, body: { error: "own_request" } });
    }
    expect(await decisionRows(id)).toBe(0);
    expect(await reqRow(id)).toMatchObject({ status: "pending", merchant_review_state: "pending" });
    expect(await eventCount(admin.id, "wallet_recovery_review_approved")).toBe(0);
  });

  it("refuses a missing reason, missing evidence, bad decision, bad id and cross origin with no state change", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(60));
    h.user = { id: admin.id };
    const { explanation: _e, ...noReason } = good;
    void _e;
    for (const body of [
      noReason,
      { ...good, decision: "rejected", explanation: "" },
      { ...good, decision: "rejected", explanation: "   short " },
      { ...good, evidenceRefs: [] },
      { ...good, evidenceRefs: undefined },
      { ...good, decision: "maybe" },
      { ...good, extra: true },
      "not json",
      null,
    ]) {
      expect((await decideReq(id, body)).status).toBe(400);
    }
    expect((await decideReq("not-a-uuid")).status).toBe(400);
    expect((await decide(decisionReq(good, "https://evil.example"), { params: Promise.resolve({ id }) })).status).toBe(403);
    expect(await decisionRows(id)).toBe(0);
    expect(await reqRow(id)).toMatchObject({ status: "pending", merchant_review_state: "pending" });
    expect(await eventCount(admin.id, "wallet_recovery_review_rejected")).toBe(0);
  });

  it("answers an unknown request id with 409 not_found", async () => {
    const admin = await makeAdmin();
    h.user = { id: admin.id };
    expect(await decideReq("00000000-0000-4000-8000-0000000fffff")).toMatchObject({ status: 409, body: { error: "not_found" } });
  });

  it("allows one decision only: a repeat or the opposite decision gets 409 and adds no records", async () => {
    const a1 = await makeAdmin();
    const a2 = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(60));
    h.user = { id: a1.id };
    expect((await decideReq(id)).status).toBe(200);
    expect(await decideReq(id)).toMatchObject({ status: 409, body: { error: "not_reviewable" } });
    h.user = { id: a2.id };
    expect(await decideReq(id, { ...good, decision: "rejected" })).toMatchObject({ status: 409, body: { error: "not_reviewable" } });
    expect(await decisionRows(id)).toBe(1);
    expect(await eventCount(a2.id, "wallet_recovery_review_rejected")).toBe(0);
    expect(await reqRow(id)).toMatchObject({ status: "pending", merchant_review_state: "approved" });
  });

  it("overlapping decisions from two admins record exactly one", async () => {
    // PGlite serializes statements on one connection. Real cross connection races are in tests/pg-concurrency.
    const a1 = await makeAdmin();
    const m = await makeUser("merchant");
    const id = await startRecovery(m, kp(), ago(60));
    h.user = { id: a1.id };
    const rs = await Promise.all([decideReq(id), decideReq(id, { ...good, decision: "rejected" })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await decisionRows(id)).toBe(1);
    expect((await as(db, svc, "select 1 from audit_events where event_type like 'wallet_recovery_review_%' and metadata->>'request_id'=$1", [id])).length).toBe(1);
  });

  it("refuses a decision when the request changed after the admin looked at it", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const t0 = ago(5);
    const id = await startRecovery(m, kp(), t0);
    h.user = { id: admin.id };
    const listed = await (await adminList(new Request("https://app.example/api/admin/wallet-recovery"))).json();
    expect((listed.requests as { id: string }[]).some((r) => r.id === id)).toBe(true);
    // The merchant cancels after the admin opened the queue.
    expect(await cancelRecovery(rpc(), { userId: m.id, requestId: id, ipHash: "x", now: ago(4) })).toBe(true);
    expect(await decideReq(id)).toMatchObject({ status: 409, body: { error: "not_reviewable" } });
    expect(await decisionRows(id)).toBe(0);
    expect((await reqRow(id)).status).toBe("cancelled");
    const after = await (await adminList(new Request("https://app.example/api/admin/wallet-recovery"))).json();
    expect((after.requests as { id: string }[]).some((r) => r.id === id)).toBe(false);
  });

  it("keeps a merchant recovery blocked until an admin approves, then completes it after the cooldown", async () => {
    const admin = await makeAdmin();
    const m = await makeUser("merchant");
    const next = kp();
    const id = await startRecovery(m, next, ago(60));
    expect(await completeAt(id, new Date(), m.id)).toEqual({ ok: false, reason: "review_required" });
    expect(await sweepDueRecoveries(rdeps(), {})).toEqual({ completed: 0, skipped: 0, failed: 0 });
    expect(await walletOf(m.id)).toBe(m.w.address);
    h.user = { id: admin.id };
    expect((await decideReq(id)).status).toBe(200);
    expect(await sweep()).toEqual({ status: 200, body: { completed: 1, skipped: 0, failed: 0 } });
    expect(await walletOf(m.id)).toBe(next.address);
  });
});
