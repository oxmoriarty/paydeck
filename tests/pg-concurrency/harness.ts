import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client, Pool } from "pg";
import { assertSafeTestUrl } from "./guard";

// Stand in for the parts of Supabase that plain PostgreSQL lacks (roles, auth schema). Test fixture only.
// auth.sessions is created so that complete_wallet_recovery exercises its session revocation branch.
const SUPABASE_STUBS = `
create schema auth;
create table auth.users (id uuid primary key, email text unique);
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

export const pgUrlConfigured = Boolean(process.env.PG_TEST_URL);

export type PgEnv = {
  pool: Pool;
  url: string;
  dbName: string;
  close(): Promise<void>;
};

/** Creates a fresh throwaway database, applies the real migrations, returns a pool of independent connections. */
export async function createPgEnv(): Promise<PgEnv> {
  const base = assertSafeTestUrl(process.env.PG_TEST_URL);
  const baseName = decodeURIComponent(base.pathname.replace(/^\//, ""));
  const dbName = `${baseName}_${randomBytes(4).toString("hex")}`;
  assertSafeTestUrl(withDb(base, dbName));

  const admin = new Client({ connectionString: withDb(base, "postgres") });
  await admin.connect();
  try {
    await admin.query(`create database "${dbName}"`);
  } finally {
    await admin.end();
  }

  const url = withDb(base, dbName);
  const setup = new Client({ connectionString: url });
  await setup.connect();
  try {
    // Roles are cluster wide, so create them only when missing.
    for (const [role, extra] of [["anon", ""], ["authenticated", ""], ["service_role", " bypassrls"]] as const) {
      await setup.query(
        `do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} nologin${extra}; end if; end $$`,
      );
    }
    await setup.query(SUPABASE_STUBS);
    const dir = path.resolve(__dirname, "../../supabase/migrations");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      try {
        await setup.query(readFileSync(path.join(dir, file), "utf8"));
      } catch (e) {
        throw new Error(`migration ${file} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await setup.end();
  }

  const pool = new Pool({ connectionString: url, max: 20 });
  return {
    pool,
    url,
    dbName,
    async close() {
      await pool.end();
      const a = new Client({ connectionString: withDb(base, "postgres") });
      await a.connect();
      try {
        await a.query(`drop database if exists "${dbName}" with (force)`);
      } finally {
        await a.end();
      }
    },
  };
}

function withDb(base: URL, db: string): string {
  const u = new URL(base.toString());
  u.pathname = `/${encodeURIComponent(db)}`;
  return u.toString();
}

export type Call = (c: Client) => Promise<unknown>;
export type Outcome = { ok: true; value: unknown } | { ok: false; code: string | undefined; message: string };

/**
 * Runs every call at the same time, each on its own connection and in its own transaction, as service_role
 * (the role the server uses). All transactions are opened first, then released together through a barrier,
 * so the statements really overlap. Each call commits when it returns and rolls back when it throws.
 */
export async function race(env: PgEnv, calls: Call[], opts: { role?: string } = {}): Promise<Outcome[]> {
  const clients = await Promise.all(calls.map(() => env.pool.connect()));
  try {
    await Promise.all(
      clients.map(async (c) => {
        await c.query("begin");
        await c.query(`set local role ${opts.role ?? "service_role"}`);
      }),
    );
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const runs = calls.map(async (call, i): Promise<Outcome> => {
      await gate;
      const c = clients[i] as unknown as Client;
      try {
        const value = await call(c);
        await c.query("commit");
        return { ok: true, value };
      } catch (e) {
        await c.query("rollback").catch(() => undefined);
        return { ok: false, code: (e as { code?: string }).code, message: (e as Error).message };
      }
    });
    release();
    return await Promise.all(runs);
  } finally {
    clients.forEach((c) => c.release());
  }
}

/** Calls a SQL function with named arguments, like Supabase `.rpc()`. */
export function fn(name: string, args: Record<string, unknown>): Call {
  const keys = Object.keys(args);
  const sql = `select public.${name}(${keys.map((k, i) => `${k} := $${i + 1}`).join(", ")}) as r`;
  return async (c) => {
    // pg sends plain objects as JSON and arrays as PostgreSQL arrays. Pass a JSON string for a jsonb array.
    const res = await c.query(sql, keys.map((k) => args[k]));
    return res.rows[0]?.r ?? null;
  };
}
