import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Minimal stand in for the Supabase auth schema and roles so the real migrations
// can run against an in process Postgres (PGlite). This is a test fixture only.
const SUPABASE_SHIM = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text unique);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

export type Actor = { role: "anon" | "authenticated" | "service_role"; userId?: string };

/** Applies every migration in order. `until` stops before the named file, to test upgrades over existing data. */
export async function createDb(until?: string): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_SHIM);
  const dir = path.resolve(__dirname, "../../supabase/migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (until && file >= until) break;
    await db.exec(readFileSync(path.join(dir, file), "utf8"));
  }
  return db;
}

/** Run a statement as a given role, the way PostgREST would. */
export async function as<T = Record<string, unknown>>(
  db: PGlite,
  actor: Actor,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${actor.role}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [actor.userId ?? ""]);
    const res = await tx.query<T>(sql, params);
    return res.rows;
  });
}

export async function expectDenied(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (e) {
    const msg = String((e as Error).message);
    if (/permission denied|row-level security|violates|append only|requires? a merchant/i.test(msg)) return;
    throw e;
  }
  throw new Error("expected the statement to be denied, but it succeeded");
}
