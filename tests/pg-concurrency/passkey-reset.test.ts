import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgEnv, fn, pgUrlConfigured, race, type PgEnv } from "./harness";
import { seedAccount, tag, type Account } from "./fixtures";

// Real PostgreSQL, real migrations, independent connections. Skipped unless PG_TEST_URL is set.
// A passkey check reset must exist once per account, complete once, and never both complete and cancel.
const ROUNDS = 6;
const PAR = 8;

let env: PgEnv;

/** An account with the check on and one proven passkey. */
async function account(): Promise<Account> {
  const a = await seedAccount(env.pool);
  const cred = `cred_${tag()}${tag()}`;
  await env.pool.query("select public.passkey_add_credential($1, $2, 'AAAA', -7)", [a.id, cred]);
  await env.pool.query("select public.passkey_record_assertion($1, $2, 1)", [a.id, cred]);
  const r = await env.pool.query("select public.passkey_set_enabled($1, true) as r", [a.id]);
  expect(r.rows[0].r.outcome).toBe("enabled");
  return a;
}
const proof = (user: string, count = 1) => Promise.all(Array.from({ length: count }, () => env.pool.query("select public.passkey_reset_record_email_check($1)", [user])));
const count = async (sql: string, params: unknown[]) => Number((await env.pool.query(`select count(*)::int as n from (${sql}) x`, params)).rows[0].n);
const request = async (user: string) => (await race(env, [fn("passkey_reset_request", { p_user: user })]))[0];
/** A pending reset whose wait is over (the 48 hour constraint ties completes_at to requested_at, so move both). */
async function duePending(user: string): Promise<string> {
  await proof(user);
  const o = await request(user);
  const id = (o.ok && (o.value as { request_id: string }).request_id) as string;
  await env.pool.query("update passkey_reset_requests set requested_at = requested_at - interval '3 days', completes_at = completes_at - interval '3 days' where id = $1", [id]);
  // The check was set up before the request, as in real life: moving the request back must not put the setup after it.
  await env.pool.query("update passkey_settings set updated_at = updated_at - interval '4 days' where user_id = $1", [user]);
  return id;
}

describe.skipIf(!pgUrlConfigured)("passkey check reset (real PostgreSQL)", () => {
  beforeAll(async () => {
    env = await createPgEnv();
  });
  afterAll(async () => {
    await env?.close();
  });

  it("duplicate requests, even with several valid codes, create exactly one pending reset", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const u = await account();
      await proof(u.id, PAR);
      const outs = await race(env, Array.from({ length: PAR }, () => fn("passkey_reset_request", { p_user: u.id })));
      expect(outs.every((o) => o.ok)).toBe(true);
      const results = outs.map((o) => (o.ok ? (o.value as { outcome: string }).outcome : "error"));
      expect(results.filter((r) => r === "requested")).toHaveLength(1);
      expect(results.filter((r) => r === "already_pending")).toHaveLength(PAR - 1);
      expect(await count("select 1 from passkey_reset_requests where user_id = $1 and status = 'pending'", [u.id])).toBe(1);
      expect(await count("select 1 from audit_events where actor_user_id = $1 and event_type = 'passkey_reset_requested'", [u.id])).toBe(1);
    }
  });

  it("one email code starts at most one reset however many requests race for it", async () => {
    const u = await account();
    await proof(u.id, 1);
    const outs = await race(env, Array.from({ length: PAR }, () => fn("passkey_reset_request", { p_user: u.id })));
    expect(outs.filter((o) => o.ok && (o.value as { outcome: string }).outcome === "requested")).toHaveLength(1);
    expect(await count("select 1 from passkey_reset_email_checks where user_id = $1 and consumed_at is not null", [u.id])).toBe(1);
  });

  it("the database refuses a second pending row and a wait other than 48 hours", async () => {
    const u = await account();
    await proof(u.id);
    await request(u.id);
    await expect(env.pool.query("insert into passkey_reset_requests (user_id, requested_at, completes_at, email_verified_at) values ($1, now(), now() + interval '48 hours', now())", [u.id])).rejects.toMatchObject({ code: "23505" });
    const v = await account();
    await expect(env.pool.query("insert into passkey_reset_requests (user_id, requested_at, completes_at, email_verified_at) values ($1, now(), now() + interval '1 hour', now())", [v.id])).rejects.toMatchObject({ code: "23514" });
  });

  it("a reset cannot complete before the wait is over, however many try", async () => {
    const u = await account();
    await proof(u.id);
    const o = await request(u.id);
    const id = (o.ok && (o.value as { request_id: string }).request_id) as string;
    const outs = await race(env, Array.from({ length: PAR }, () => fn("passkey_reset_complete", { p_request_id: id })));
    expect(outs.every((x) => x.ok && (x.value as { outcome: string }).outcome === "not_due")).toBe(true);
    expect((await env.pool.query("select public.passkey_state($1) as s", [u.id])).rows[0].s).toMatchObject({ enabled: true, credentials: 1 });
  });

  it("simultaneous completions give exactly one completion and one set of audit rows", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const u = await account();
      const id = await duePending(u.id);
      const outs = await race(env, Array.from({ length: PAR }, () => fn("passkey_reset_complete", { p_request_id: id })));
      expect(outs.every((o) => o.ok)).toBe(true);
      const results = outs.map((o) => (o.ok ? (o.value as { outcome: string }).outcome : "error"));
      expect(results.filter((r) => r === "completed")).toHaveLength(1);
      expect(results.filter((r) => r === "not_pending")).toHaveLength(PAR - 1);
      expect((await env.pool.query("select public.passkey_state($1) as s", [u.id])).rows[0].s).toEqual({ enabled: false, credentials: 0, verified: 0 });
      expect(await count("select 1 from audit_events where actor_user_id = $1 and event_type = 'passkey_reset_completed'", [u.id])).toBe(1);
      expect(await count("select 1 from audit_events where actor_user_id = $1 and event_type = 'passkey_check_disabled'", [u.id])).toBe(1);
      expect(await count("select 1 from wallets where user_id = $1", [u.id])).toBe(1);
    }
  });

  it("a completion racing a cancel has one winner and never both", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const u = await account();
      const id = await duePending(u.id);
      const calls = [
        ...Array.from({ length: 3 }, () => fn("passkey_reset_complete", { p_request_id: id })),
        ...Array.from({ length: 3 }, () => fn("passkey_reset_cancel", { p_user: u.id })),
      ];
      const outs = await race(env, calls);
      expect(outs.every((o) => o.ok)).toBe(true);
      const results = outs.map((o) => (o.ok ? (o.value as { outcome: string }).outcome : "error"));
      const completed = results.filter((r) => r === "completed").length;
      const cancelled = results.filter((r) => r === "cancelled").length;
      expect(completed + cancelled).toBe(1);
      const st = (await env.pool.query("select public.passkey_state($1) as s", [u.id])).rows[0].s;
      if (completed) {
        expect(st.enabled).toBe(false);
        expect(await count("select 1 from audit_events where actor_user_id = $1 and event_type = 'passkey_reset_cancelled'", [u.id])).toBe(0);
      } else {
        expect(st).toMatchObject({ enabled: true, credentials: 1 });
        expect(await count("select 1 from audit_events where actor_user_id = $1 and event_type = 'passkey_reset_completed'", [u.id])).toBe(0);
      }
    }
  });
});
