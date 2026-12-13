import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgEnv, fn, pgUrlConfigured, race, type PgEnv } from "./harness";
import { seedAccount, tag, type Account } from "./fixtures";

// Real PostgreSQL, real migrations, independent connections. Skipped unless PG_TEST_URL is set.
// A passkey challenge must work exactly once however many requests race for it, and a sign counter must only move forward.
const ROUNDS = 10;
const PAR = 8;

let env: PgEnv;
let user: Account;

const issue = async (purpose = "send", binding = "pay_x"): Promise<{ id: string; hash: string }> => {
  const hash = `h_${tag()}${tag()}`;
  const r = await env.pool.query("select public.passkey_issue_challenge($1, $2, $3, $4, 180) as id", [user.id, purpose, binding, hash]);
  return { id: r.rows[0].id as string, hash };
};

describe.skipIf(!pgUrlConfigured)("passkey challenges and counters (real PostgreSQL)", () => {
  beforeAll(async () => {
    env = await createPgEnv();
    user = await seedAccount(env.pool);
  });
  afterAll(async () => {
    await env?.close();
  });

  it("a challenge is consumed by exactly one of many simultaneous requests", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const c = await issue();
      const args = { p_id: c.id, p_user: user.id, p_purpose: "send", p_binding: "pay_x", p_challenge_hash: c.hash };
      const outs = await race(env, Array.from({ length: PAR }, () => fn("passkey_consume_challenge", args)));
      expect(outs.every((o) => o.ok)).toBe(true);
      expect(outs.filter((o) => o.ok && o.value === true)).toHaveLength(1);
    }
  });

  it("a wrong binding, purpose or hash never consumes the challenge, and an expired one cannot be used", async () => {
    const c = await issue();
    const base = { p_id: c.id, p_user: user.id, p_purpose: "send", p_binding: "pay_x", p_challenge_hash: c.hash };
    const [a, b, d] = await race(env, [fn("passkey_consume_challenge", { ...base, p_binding: "pay_y" }), fn("passkey_consume_challenge", { ...base, p_purpose: "disable" }), fn("passkey_consume_challenge", { ...base, p_challenge_hash: "nope" })]);
    expect([a, b, d].map((o) => o.ok && o.value)).toEqual([false, false, false]);
    expect((await race(env, [fn("passkey_consume_challenge", base)]))[0]).toMatchObject({ ok: true, value: true });
    const old = await issue();
    await env.pool.query("update passkey_challenges set expires_at = now() - interval '1 second' where id = $1", [old.id]);
    expect((await race(env, [fn("passkey_consume_challenge", { ...base, p_id: old.id, p_challenge_hash: old.hash })]))[0]).toMatchObject({ ok: true, value: false });
  });

  it("racing assertions with the same counter value: only one advances it", async () => {
    const cred = `cred_${tag()}${tag()}`;
    await env.pool.query("select public.passkey_add_credential($1, $2, 'AAAA', -7)", [user.id, cred]);
    const args = { p_user: user.id, p_credential_id: cred, p_new_count: 7 };
    const outs = await race(env, Array.from({ length: PAR }, () => fn("passkey_record_assertion", args)));
    expect(outs.filter((o) => o.ok && o.value === true)).toHaveLength(1);
    const lower = await race(env, [fn("passkey_record_assertion", { ...args, p_new_count: 3 })]);
    expect(lower[0]).toMatchObject({ ok: true, value: false });
    expect((await env.pool.query("select sign_count from passkey_credentials where credential_id = $1", [cred])).rows[0].sign_count).toBe("7");
  });
});
