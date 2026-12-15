import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createPgEnv, fn, pgUrlConfigured, race, type Outcome, type PgEnv } from "./harness";
import { count, randomAddress, seedAccount, seedAdmin, tag, type Account, type Row } from "./fixtures";

// Real PostgreSQL, real migrations, independent connections. Skipped unless PG_TEST_URL is set.
const ROUNDS = 12;
const HOURS = 3600_000;

let env: PgEnv;

const out = (o: Outcome) => {
  if (!o.ok) throw new Error(`unexpected database error ${o.code}: ${o.message}`);
  return o.value as Row;
};
const okAll = (os: Outcome[]) => os.map(out);
const one = async (call: ReturnType<typeof fn>) => out((await race(env, [call]))[0]);

async function challenge(user: string, address: string, purpose: string, expiresInMs = HOURS): Promise<{ id: string; hash: string }> {
  const id = randomUUID();
  const hash = `h_${tag()}${tag()}`;
  await env.pool.query(
    `insert into wallet_challenges (id, wallet_address, nonce_hash, domain, purpose, user_id, expires_at)
     values ($1, $2, $3, 'paydeck.example', $4, $5, now() + ($6 || ' milliseconds')::interval)`,
    [id, address, hash, purpose, user, String(expiresInMs)],
  );
  return { id, hash };
}

/** Challenges for a replacement of `user`'s current wallet with `to`. */
async function replacement(user: Account, to: string) {
  const old = await challenge(user.id, user.wallet, "wallet-replace-old");
  const nu = await challenge(user.id, to, "wallet-replace-new");
  return fn("replace_wallet", {
    p_user_id: user.id, p_old_challenge_id: old.id, p_old_nonce_hash: old.hash,
    p_new_challenge_id: nu.id, p_new_nonce_hash: nu.hash, p_new_address: to,
  });
}

const walletOf = async (userId: string) => (await env.pool.query("select address from wallets where user_id = $1", [userId])).rows[0]?.address as string;
const audits = (userId: string, type: string) =>
  count(env.pool, "select 1 from audit_events where actor_user_id = $1 and event_type = $2", [userId, type]);
const consumed = (id: string) =>
  env.pool.query("select consumed_at is not null as c from wallet_challenges where id = $1", [id]).then((r) => r.rows[0].c as boolean);

/** Creates a pending recovery request that is already past its 48 hour cooldown. */
async function dueRecovery(user: Account, to: string) {
  const past = new Date(Date.now() - 49 * HOURS).toISOString();
  await env.pool.query("select public.record_recovery_email_check($1, $2::timestamptz)", [user.id, past]);
  const c = await challenge(user.id, to, "wallet-recovery");
  const r = await env.pool.query(
    "select public.request_wallet_recovery($1, $2, $3, $4, 'proof message', 'proof signature', null, $5::timestamptz) as r",
    [user.id, c.id, c.hash, to, past],
  );
  expect(r.rows[0].r.status).toBe("requested");
  return r.rows[0].r.request_id as string;
}

describe.skipIf(!pgUrlConfigured)("real PostgreSQL concurrency: wallets", () => {
  beforeAll(async () => {
    env = await createPgEnv();
  });
  afterAll(async () => {
    await env?.close();
  });

  describe("wallet kind column (unused by the app)", () => {
    it("every wallet starts as external and the constraint rejects other kinds", async () => {
      const user = await seedAccount(env.pool);
      const kind = (await env.pool.query("select wallet_kind from wallets where user_id = $1", [user.id])).rows[0].wallet_kind;
      expect(kind).toBe("external");
      await expect(env.pool.query("update wallets set wallet_kind = 'custodial' where user_id = $1", [user.id])).rejects.toThrow();
    });

    it("replace_wallet_with_kind swaps the wallet and sets the kind in one step", async () => {
      const user = await seedAccount(env.pool);
      const to = randomAddress();
      const old = await challenge(user.id, user.wallet, "wallet-replace-old");
      const nu = await challenge(user.id, to, "wallet-replace-new");
      const r = await one(
        fn("replace_wallet_with_kind", {
          p_user_id: user.id, p_old_challenge_id: old.id, p_old_nonce_hash: old.hash,
          p_new_challenge_id: nu.id, p_new_nonce_hash: nu.hash, p_new_address: to, p_new_kind: "embedded",
        }),
      );
      expect(r.status).toBe("replaced");
      expect(await walletOf(user.id)).toBe(to);
      expect((await env.pool.query("select wallet_kind from wallets where user_id = $1", [user.id])).rows[0].wallet_kind).toBe("embedded");
    });

    it("a failed replacement leaves the kind alone, and an unknown kind is refused before anything changes", async () => {
      const user = await seedAccount(env.pool);
      const to = randomAddress();
      const old = await challenge(user.id, user.wallet, "wallet-replace-old");
      const nu = await challenge(user.id, to, "wallet-replace-new");
      const bad = await one(
        fn("replace_wallet_with_kind", {
          p_user_id: user.id, p_old_challenge_id: old.id, p_old_nonce_hash: old.hash,
          p_new_challenge_id: nu.id, p_new_nonce_hash: nu.hash, p_new_address: to, p_new_kind: "custodial",
        }),
      );
      expect(bad.status).toBe("challenge_invalid");
      expect(await walletOf(user.id)).toBe(user.wallet);
      expect(await consumed(old.id)).toBe(false);
      const wrongNonce = await one(
        fn("replace_wallet_with_kind", {
          p_user_id: user.id, p_old_challenge_id: old.id, p_old_nonce_hash: "nope",
          p_new_challenge_id: nu.id, p_new_nonce_hash: nu.hash, p_new_address: to, p_new_kind: "embedded",
        }),
      );
      expect(wrongNonce.status).toBe("challenge_invalid");
      expect((await env.pool.query("select wallet_kind from wallets where user_id = $1", [user.id])).rows[0].wallet_kind).toBe("external");
    });
  });

  describe("scenario 6: two concurrent replacement or recovery requests on one account", () => {
    it("two replacements of the same wallet: one succeeds, the other changes nothing", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const user = await seedAccount(env.pool);
        const first = randomAddress();
        const second = randomAddress();
        const r1 = await replacement(user, first);
        const r2 = await replacement(user, second);
        const res = okAll(await race(env, [r1, r2]));
        expect(res.map((r) => r.status).sort()).toEqual(["challenge_invalid", "replaced"]);
        const winner = res[0].status === "replaced" ? first : second;
        expect(await walletOf(user.id)).toBe(winner);
        expect(await audits(user.id, "wallet_replaced")).toBe(1);
        // The failed replacement did not burn its challenges and did not leave a second wallet row.
        expect(await count(env.pool, "select 1 from wallets where user_id = $1", [user.id])).toBe(1);
        expect(await count(env.pool, "select 1 from wallets where address in ($1, $2)", [first, second])).toBe(1);
      }
    });

    it("two requests spending the same challenges: one succeeds, the challenges are spent once", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const user = await seedAccount(env.pool);
        const to = randomAddress();
        const old = await challenge(user.id, user.wallet, "wallet-replace-old");
        const nu = await challenge(user.id, to, "wallet-replace-new");
        const call = fn("replace_wallet", {
          p_user_id: user.id, p_old_challenge_id: old.id, p_old_nonce_hash: old.hash,
          p_new_challenge_id: nu.id, p_new_nonce_hash: nu.hash, p_new_address: to,
        });
        const res = okAll(await race(env, [call, call]));
        expect(res.map((r) => r.status).sort()).toEqual(["replaced", "same_wallet"]);
        expect(await walletOf(user.id)).toBe(to);
        expect(await audits(user.id, "wallet_replaced")).toBe(1);
        expect(await consumed(old.id)).toBe(true);
        expect(await consumed(nu.id)).toBe(true);
      }
    });

    it("two recovery requests on one account: one pending request, one audit record", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const user = await seedAccount(env.pool);
        const now = new Date().toISOString();
        await env.pool.query("select public.record_recovery_email_check($1, $2::timestamptz)", [user.id, now]);
        await env.pool.query("select public.record_recovery_email_check($1, $2::timestamptz)", [user.id, now]);
        const mk = async () => {
          const to = randomAddress();
          const c = await challenge(user.id, to, "wallet-recovery");
          return fn("request_wallet_recovery", {
            p_user_id: user.id, p_challenge_id: c.id, p_nonce_hash: c.hash, p_new_address: to,
            p_proof_message: "m", p_proof_signature: "s", p_ip_hash: null, p_now: now,
          });
        };
        const res = okAll(await race(env, [await mk(), await mk()]));
        expect(res.map((r) => r.status).sort()).toEqual(["already_pending", "requested"]);
        expect(await count(env.pool, "select 1 from wallet_recovery_requests where user_id = $1 and status = 'pending'", [user.id])).toBe(1);
        expect(await audits(user.id, "wallet_recovery_requested")).toBe(1);
        // Exactly one email proof and one challenge were spent.
        expect(await count(env.pool, "select 1 from wallet_recovery_email_checks where user_id = $1 and consumed_at is not null", [user.id])).toBe(1);
        expect(await count(env.pool, "select 1 from wallet_challenges where user_id = $1 and consumed_at is not null", [user.id])).toBe(1);
      }
    });

    it("two completions of one recovery request: the wallet changes once, sessions revoked, one audit trail", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const user = await seedAccount(env.pool);
        const to = randomAddress();
        await env.pool.query("insert into auth.sessions (user_id) values ($1), ($1)", [user.id]);
        const id = await dueRecovery(user, to);
        const call = fn("complete_wallet_recovery", { p_request_id: id });
        const res = okAll(await race(env, [call, call, call]));
        expect(res.map((r) => r.status).sort()).toEqual(["completed", "not_pending", "not_pending"]);
        expect(await walletOf(user.id)).toBe(to);
        expect(await audits(user.id, "wallet_recovery_completed")).toBe(1);
        expect(await audits(user.id, "wallet_recovery_approved")).toBe(1);
        expect(await count(env.pool, "select 1 from auth.sessions where user_id = $1", [user.id])).toBe(0);
        expect(await count(env.pool, "select 1 from wallet_recovery_requests where id = $1 and status = 'completed'", [id])).toBe(1);
      }
    });

    it("recovery completion versus a normal replacement: the wallet is changed by exactly one of them", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const user = await seedAccount(env.pool);
        const viaRecovery = randomAddress();
        const viaReplace = randomAddress();
        const id = await dueRecovery(user, viaRecovery);
        const rep = await replacement(user, viaReplace);
        const [rec, repl] = okAll(await race(env, [fn("complete_wallet_recovery", { p_request_id: id }), rep]));
        const final = await walletOf(user.id);
        if (rec.status === "completed") {
          expect(final).toBe(viaRecovery);
          expect(repl.status).toBe("challenge_invalid");
        } else {
          expect(rec.status).toBe("wallet_changed");
          expect(repl.status).toBe("replaced");
          expect(final).toBe(viaReplace);
          expect(await count(env.pool, "select 1 from wallet_recovery_requests where id = $1 and status = 'rejected'", [id])).toBe(1);
        }
        expect(await count(env.pool, "select 1 from wallets where user_id = $1", [user.id])).toBe(1);
        expect(await count(env.pool, "select 1 from wallets where address in ($1, $2)", [viaRecovery, viaReplace])).toBe(1);
      }
    });

    it("cancellation versus completion: the request ends cancelled or completed, never both", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const user = await seedAccount(env.pool);
        const to = randomAddress();
        const id = await dueRecovery(user, to);
        const [cancel, complete] = okAll(await race(env, [
          fn("cancel_wallet_recovery", { p_user_id: user.id, p_request_id: id }),
          fn("complete_wallet_recovery", { p_request_id: id }),
        ]));
        const status = (await env.pool.query("select status from wallet_recovery_requests where id = $1", [id])).rows[0].status;
        if (status === "cancelled") {
          expect(cancel.status).toBe("cancelled");
          expect(complete.status).toBe("not_pending");
          expect(await walletOf(user.id)).toBe(user.wallet);
        } else {
          expect(status).toBe("completed");
          expect(cancel.status).toBe("not_pending");
          expect(await walletOf(user.id)).toBe(to);
        }
      }
    });

    it("two admins reviewing one merchant recovery: one decision is recorded", async () => {
      const a1 = await seedAdmin(env.pool);
      const a2 = await seedAdmin(env.pool);
      for (let i = 0; i < ROUNDS; i++) {
        const merchant = await seedAccount(env.pool, "merchant");
        const id = await dueRecovery(merchant, randomAddress());
        const review = (who: string, decision: string) =>
          fn("review_wallet_recovery", { p_admin: who, p_request_id: id, p_decision: decision, p_explanation: "Reviewed the evidence in full.", p_evidence: JSON.stringify(["ticket:1"]) });
        const res = okAll(await race(env, [review(a1, "approved"), review(a2, "rejected")]));
        expect(res.filter((r) => r.status === "not_reviewable")).toHaveLength(1);
        expect(await count(env.pool, "select 1 from wallet_recovery_decisions where request_id = $1", [id])).toBe(1);
        const final = (await env.pool.query("select status, merchant_review_state from wallet_recovery_requests where id = $1", [id])).rows[0];
        const decided = res.find((r) => r.status !== "not_reviewable")!.status;
        expect(final.merchant_review_state).toBe(decided);
      }
    });
  });

  describe("scenario 7: two different accounts register the same wallet", () => {
    it("direct registration: the unique constraint admits one account and rolls the other back", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const a = await seedAccount(env.pool, "personal", null);
        const b = await seedAccount(env.pool, "personal", null);
        const address = randomAddress();
        const insert = (u: Account) => async (c: import("pg").Client) => {
          await c.query("insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [u.id, address]);
          await c.query("insert into audit_events (actor_user_id, event_type, metadata) values ($1, 'wallet_linked', '{}'::jsonb)", [u.id]);
          return "inserted";
        };
        const res = await race(env, [insert(a), insert(b)]);
        expect(res.filter((r) => r.ok)).toHaveLength(1);
        const loser = res.find((r) => !r.ok)!;
        expect(loser.ok === false && loser.code).toBe("23505");
        expect(await count(env.pool, "select 1 from wallets where address = $1", [address])).toBe(1);
        // The loser's audit row rolled back with its wallet insert: no wallet, no audit record.
        const owners = (await env.pool.query("select user_id from wallets where address = $1", [address])).rows.map((r) => r.user_id);
        const loserId = owners[0] === a.id ? b.id : a.id;
        expect(await audits(loserId, "wallet_linked")).toBe(0);
        expect(await audits(owners[0], "wallet_linked")).toBe(1);
        expect(await count(env.pool, "select 1 from wallets where user_id = $1", [loserId])).toBe(0);
      }
    });

    it("two accounts replacing their wallet with the same address: one gets it, the other keeps its own", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const a = await seedAccount(env.pool);
        const b = await seedAccount(env.pool);
        const target = randomAddress();
        const ra = await replacement(a, target);
        const rb = await replacement(b, target);
        const res = okAll(await race(env, [ra, rb]));
        expect(res.map((r) => r.status).sort()).toEqual(["replaced", "wallet_unavailable"]);
        expect(await count(env.pool, "select 1 from wallets where address = $1", [target])).toBe(1);
        const [wa, wb] = [await walletOf(a.id), await walletOf(b.id)];
        const winner = res[0].status === "replaced" ? [a, wa] : [b, wb];
        const loser = res[0].status === "replaced" ? [b, wb, b.wallet] : [a, wa, a.wallet];
        expect(winner[1]).toBe(target);
        expect(loser[1]).toBe(loser[2]);
        expect(await audits((winner[0] as Account).id, "wallet_replaced")).toBe(1);
        expect(await audits((loser[0] as Account).id, "wallet_replaced")).toBe(0);
      }
    });

    it("two recoveries to the same address complete: one wallet change, the other request is rejected and audited", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const a = await seedAccount(env.pool);
        const b = await seedAccount(env.pool);
        const target = randomAddress();
        const ia = await dueRecovery(a, target);
        const ib = await dueRecovery(b, target);
        const res = okAll(await race(env, [fn("complete_wallet_recovery", { p_request_id: ia }), fn("complete_wallet_recovery", { p_request_id: ib })]));
        expect(res.map((r) => r.status).sort()).toEqual(["completed", "wallet_unavailable"]);
        expect(await count(env.pool, "select 1 from wallets where address = $1", [target])).toBe(1);
        const loserIdx = res[0].status === "completed" ? 1 : 0;
        const [loserUser, loserReq, loserOld] = loserIdx === 1 ? [b, ib, b.wallet] : [a, ia, a.wallet];
        expect(await walletOf(loserUser.id)).toBe(loserOld);
        expect(await count(env.pool, "select 1 from wallet_recovery_requests where id = $1 and status = 'rejected' and rejected_reason = 'wallet_unavailable'", [loserReq])).toBe(1);
        expect(await audits(loserUser.id, "wallet_recovery_rejected")).toBe(1);
        expect(await audits(loserUser.id, "wallet_recovery_completed")).toBe(0);
      }
    });
  });

  describe("recovery hardening: competing completions and competing admin decisions", () => {
    const reviewCall = (admin: string, id: string, decision: string) =>
      fn("review_wallet_recovery", { p_admin: admin, p_request_id: id, p_decision: decision, p_explanation: "Reviewed the evidence in full.", p_evidence: JSON.stringify(["ticket:1"]) });
    const reviewAudits = (id: string) =>
      count(env.pool, "select 1 from audit_events where event_type like 'wallet_recovery_review_%' and metadata->>'request_id' = $1", [id]);

    // Scope: this targets the idempotency of complete_wallet_recovery under overlap, so it calls the SQL function
    // directly. The route and sweepDueRecoveries under overlap are covered on PGlite in
    // tests/integration/recovery-hardening.test.ts (single connection, so not a true race).
    it("overlapping sweeps: each completes every due request in its own transaction, each wallet changes once", async () => {
      for (let i = 0; i < 4; i++) {
        const users = await Promise.all([seedAccount(env.pool), seedAccount(env.pool), seedAccount(env.pool)]);
        const targets = users.map(() => randomAddress());
        const ids: string[] = [];
        for (let j = 0; j < users.length; j++) {
          await env.pool.query("insert into auth.sessions (user_id) values ($1), ($1)", [users[j].id]);
          ids.push(await dueRecovery(users[j], targets[j]));
        }
        const sweep = async (c: import("pg").Client) => {
          const out: string[] = [];
          for (const id of ids) out.push((await c.query("select public.complete_wallet_recovery(p_request_id := $1) as r", [id])).rows[0].r.status);
          return out;
        };
        const res = await race(env, [sweep, sweep, sweep]);
        expect(res.every((r) => r.ok)).toBe(true);
        const all = res.flatMap((r) => (r.ok ? (r.value as string[]) : []));
        expect(all.filter((s) => s === "completed")).toHaveLength(users.length);
        expect(all.filter((s) => s === "not_pending")).toHaveLength(users.length * 2);
        for (let j = 0; j < users.length; j++) {
          expect(await walletOf(users[j].id)).toBe(targets[j]);
          expect(await audits(users[j].id, "wallet_recovery_completed")).toBe(1);
          expect(await audits(users[j].id, "wallet_recovery_approved")).toBe(1);
          expect(await count(env.pool, "select 1 from auth.sessions where user_id = $1", [users[j].id])).toBe(0);
        }
      }
    });

    it("session revocation only touches the account that recovered", async () => {
      const a = await seedAccount(env.pool);
      const b = await seedAccount(env.pool);
      await env.pool.query("insert into auth.sessions (user_id) values ($1), ($1), ($2), ($2)", [a.id, b.id]);
      const id = await dueRecovery(a, randomAddress());
      okAll(await race(env, [fn("complete_wallet_recovery", { p_request_id: id })]));
      expect(await count(env.pool, "select 1 from auth.sessions where user_id = $1", [a.id])).toBe(0);
      expect(await count(env.pool, "select 1 from auth.sessions where user_id = $1", [b.id])).toBe(2);
    });

    it("admin rejection versus completion: the request ends rejected or the review blocks completion, never a moved wallet after rejection", async () => {
      const admin = await seedAdmin(env.pool);
      for (let i = 0; i < ROUNDS; i++) {
        const merchant = await seedAccount(env.pool, "merchant");
        const to = randomAddress();
        const id = await dueRecovery(merchant, to);
        const [rev, comp] = okAll(await race(env, [reviewCall(admin, id, "rejected"), fn("complete_wallet_recovery", { p_request_id: id })]));
        // Completion needs an approved review, so it can never win against a request still in review.
        expect(rev.status).toBe("rejected");
        expect(["review_required", "not_pending"]).toContain(comp.status);
        expect(await walletOf(merchant.id)).toBe(merchant.wallet);
        expect(await count(env.pool, "select 1 from wallet_recovery_requests where id = $1 and status = 'rejected' and rejected_reason = 'admin_rejected'", [id])).toBe(1);
        expect(await audits(merchant.id, "wallet_recovery_completed")).toBe(0);
        expect(await reviewAudits(id)).toBe(1);
      }
    });

    it("admin approval versus cancellation by the merchant: one terminal outcome, one consistent record set", async () => {
      const admin = await seedAdmin(env.pool);
      for (let i = 0; i < ROUNDS; i++) {
        const merchant = await seedAccount(env.pool, "merchant");
        const id = await dueRecovery(merchant, randomAddress());
        const [rev, cancel] = okAll(await race(env, [reviewCall(admin, id, "approved"), fn("cancel_wallet_recovery", { p_user_id: merchant.id, p_request_id: id })]));
        const row = (await env.pool.query("select status, merchant_review_state from wallet_recovery_requests where id = $1", [id])).rows[0];
        if (row.status === "cancelled") {
          expect(cancel.status).toBe("cancelled");
          // Either the approval landed first and was then cancelled, or it was refused.
          expect(["approved", "not_reviewable"]).toContain(rev.status);
        } else {
          expect(rev.status).toBe("approved");
          expect(cancel.status).toBe("not_pending");
        }
        expect(await walletOf(merchant.id)).toBe(merchant.wallet);
        expect(await reviewAudits(id)).toBe(rev.status === "approved" ? 1 : 0);
        expect(await count(env.pool, "select 1 from wallet_recovery_decisions where request_id = $1", [id])).toBe(rev.status === "approved" ? 1 : 0);
      }
    });

    it("three admins deciding one request: one decision, one decision record, one audit row", async () => {
      const admins = [await seedAdmin(env.pool), await seedAdmin(env.pool), await seedAdmin(env.pool)];
      for (let i = 0; i < ROUNDS; i++) {
        const merchant = await seedAccount(env.pool, "merchant");
        const id = await dueRecovery(merchant, randomAddress());
        const res = okAll(await race(env, admins.map((a, k) => reviewCall(a, id, k % 2 ? "rejected" : "approved"))));
        expect(res.filter((r) => r.status === "not_reviewable")).toHaveLength(2);
        expect(await count(env.pool, "select 1 from wallet_recovery_decisions where request_id = $1", [id])).toBe(1);
        expect(await reviewAudits(id)).toBe(1);
      }
    });

    it("an admin cannot decide their own request even when racing another admin", async () => {
      const own = await seedAdmin(env.pool);
      const other = await seedAdmin(env.pool);
      const ownAccount: Account = { id: own, wallet: randomAddress(), username: `u${tag()}` };
      await env.pool.query("insert into profiles (id, username, username_normalized, account_type) values ($1, $2, $2, 'merchant') on conflict (id) do update set account_type = 'merchant'", [own, ownAccount.username]);
      await env.pool.query("insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [own, ownAccount.wallet]);
      const id = await dueRecovery(ownAccount, randomAddress());
      const res = okAll(await race(env, [reviewCall(own, id, "approved"), reviewCall(other, id, "rejected")]));
      expect(res.map((r) => r.status).sort()).toEqual(["own_request", "rejected"]);
      expect(await count(env.pool, "select 1 from wallet_recovery_decisions where request_id = $1 and admin_user_id = $2", [id, own])).toBe(0);
    });

    it("a failure at the end of completion rolls back wallet, request state, session deletion and audit rows together", async () => {
      const user = await seedAccount(env.pool);
      const to = randomAddress();
      await env.pool.query("insert into auth.sessions (user_id) values ($1), ($1)", [user.id]);
      const id = await dueRecovery(user, to);
      await env.pool.query(`create or replace function test_fail_audit() returns trigger language plpgsql as $$
        begin
          if new.event_type = 'wallet_recovery_completed' and new.actor_user_id = '${user.id}'::uuid then raise exception 'injected failure'; end if;
          return new;
        end $$`);
      await env.pool.query("create trigger test_fail_audit before insert on audit_events for each row execute function test_fail_audit()");
      try {
        const [res] = await race(env, [fn("complete_wallet_recovery", { p_request_id: id })]);
        expect(res.ok).toBe(false);
        expect(await walletOf(user.id)).toBe(user.wallet);
        expect(await count(env.pool, "select 1 from wallet_recovery_requests where id = $1 and status = 'pending' and completed_at is null", [id])).toBe(1);
        expect(await count(env.pool, "select 1 from auth.sessions where user_id = $1", [user.id])).toBe(2);
        expect(await audits(user.id, "wallet_recovery_approved")).toBe(0);
        expect(await audits(user.id, "wallet_recovery_completed")).toBe(0);
      } finally {
        await env.pool.query("drop trigger test_fail_audit on audit_events");
      }
      const [again] = okAll(await race(env, [fn("complete_wallet_recovery", { p_request_id: id })]));
      expect(again.status).toBe("completed");
      expect(await walletOf(user.id)).toBe(to);
    });
  });

  it("every wallet row belongs to one account and every account has at most one wallet", async () => {
    expect(await count(env.pool, "select address from wallets group by address having count(*) > 1")).toBe(0);
    expect(await count(env.pool, "select user_id from wallets group by user_id having count(*) > 1")).toBe(0);
    expect(await count(env.pool, "select 1 from wallet_recovery_requests r where r.status = 'pending' group by r.user_id having count(*) > 1")).toBe(0);
  });
});
