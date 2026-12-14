import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgEnv, pgUrlConfigured, type PgEnv } from "./harness";
import { seedAccount } from "./fixtures";

// Real PostgreSQL, real migrations. Skipped unless PG_TEST_URL is set.
let env: PgEnv;

describe.skipIf(!pgUrlConfigured)("merchant account type is one way (real PostgreSQL)", () => {
  beforeAll(async () => {
    env = await createPgEnv();
  });
  afterAll(async () => {
    await env?.close();
  });

  it("allows personal to merchant and blocks merchant to personal", async () => {
    const a = await seedAccount(env.pool, "personal");
    await env.pool.query("update profiles set account_type = 'merchant' where id = $1", [a.id]);
    await expect(env.pool.query("update profiles set account_type = 'personal' where id = $1", [a.id])).rejects.toThrow(/cannot be changed back/);
    const r = await env.pool.query("select account_type from profiles where id = $1", [a.id]);
    expect(r.rows[0].account_type).toBe("merchant");
    const m = await seedAccount(env.pool, "merchant");
    await expect(env.pool.query("update profiles set account_type = 'personal' where id = $1", [m.id])).rejects.toThrow(/cannot be changed back/);
  });
});
