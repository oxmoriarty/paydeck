import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createDb, expectDenied } from "./db-harness";
import { IDS, seedUsers } from "./payments-harness";
import { PAYER, RECIPIENT, OTHER } from "../fixtures/solana";

/** Real migrations on PGlite. */
const svc = { role: "service_role" } as const;
const ADMIN = "00000000-0000-4000-8000-0000000000aa";
const NEW = "7".repeat(44);
let db: PGlite;

type H = { id: string; state: string; status: string; user_id: string; business_name: string | null } & Record<string, unknown>;
const history = (admin: string, limit?: number) =>
  as<{ r: H[] }>(db, svc, "select public.admin_wallet_recovery_history($1, coalesce($2, 30)) as r", [admin, limit ?? null]).then((x) => x[0].r);

let n = 0;
async function insert(userId: string, status: string, review: string, extra = "") {
  n += 1;
  const at = `2027-01-${String(10 + n).padStart(2, "0")}T10:00:00Z`;
  const rows = await as<{ id: string }>(
    db,
    svc,
    `insert into wallet_recovery_requests (user_id, old_address, new_address, status, requested_at, completes_at, email_verified_at,
       proof_message, proof_signature, merchant_review_state ${extra ? ", " + extra.split("=")[0] : ""})
     values ($1, 'old', $2, $3, $4::timestamptz, $4::timestamptz + interval '48 hours', $4::timestamptz, 'SECRET-PROOF-MESSAGE', 'SECRET-PROOF-SIG', $5
       ${extra ? ", " + extra.split("=")[1] : ""}) returning id`,
    [userId, NEW, status, at, review],
  );
  return rows[0].id;
}

beforeAll(async () => {
  db = await createDb();
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
  await db.query("insert into auth.users (id, email) values ($1, 'admin@example.test')", [ADMIN]);
  await db.query("insert into admin_users (user_id) values ($1)", [ADMIN]);
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
});

describe("admin_wallet_recovery_history", () => {
  it("refuses non admins, merchants, anon and client roles", async () => {
    await expect(as(db, svc, "select public.admin_wallet_recovery_history($1)", [IDS.recipient])).rejects.toThrow(/admin required/);
    await expect(as(db, svc, "select public.admin_wallet_recovery_history($1)", [IDS.payer])).rejects.toThrow(/admin required/);
    await expectDenied(as(db, { role: "authenticated", userId: IDS.recipient }, "select public.admin_wallet_recovery_history($1)", [ADMIN]));
    await expectDenied(as(db, { role: "anon" }, "select public.admin_wallet_recovery_history($1)", [ADMIN]));
  });

  it("is empty before any request", async () => {
    expect(await history(ADMIN)).toEqual([]);
  });

  it("returns every state, newest first, excludes non merchant requests and leaks no proof data", async () => {
    // One pending request per user is allowed, so older ones are closed first.
    const completed = await insert(IDS.recipient, "completed", "approved", "completed_at='2027-01-20T10:00:00Z'");
    const cancelled = await insert(IDS.recipient, "cancelled", "pending", "cancelled_at='2027-01-21T10:00:00Z'");
    const rejected = await insert(IDS.recipient, "rejected", "rejected", "rejected_reason='admin_rejected'");
    const approved = await insert(IDS.recipient, "pending", "approved");
    await insert(IDS.payer, "pending", "not_required");

    const rows = await history(ADMIN);
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      [approved, "awaiting_cooldown"],
      [rejected, "rejected"],
      [cancelled, "cancelled"],
      [completed, "completed"],
    ]);
    expect(rows.every((r) => r.business_name === "Shop Ltd")).toBe(true);
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/SECRET-PROOF|proof_|email|rejected_reason|admin_rejected/);

    await db.query("update wallet_recovery_requests set status='cancelled' where id=$1", [approved]);
    const pendingId = await insert(IDS.recipient, "pending", "pending");
    const after = await history(ADMIN);
    expect(after[0]).toMatchObject({ id: pendingId, state: "pending_review", status: "pending" });
  });

  it("caps the limit and leaves the pending queue unchanged", async () => {
    expect(await history(ADMIN, 2)).toHaveLength(2);
    const q = await as<{ r: { id: string }[] }>(db, svc, "select public.admin_wallet_recovery_queue($1) as r", [ADMIN]);
    expect(q[0].r).toHaveLength(1);
  });
});
