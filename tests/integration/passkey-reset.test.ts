import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { cancelReset, completeReset, recordResetEmailVerification, requestReset, resetStatus, sweepDueResets, type ResetDeps } from "@/lib/passkey/reset";
import { passkeyConfigFromAppUrl, passkeySendGate, PasskeyStore } from "@/lib/passkey/service";
import { PAYER, RECIPIENT, OTHER } from "../fixtures/solana";
import { createDb } from "./db-harness";
import { IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Real migrations on PGlite. Time is injected: nothing waits 48 hours. */
let db: PGlite;
let store: PasskeyStore;
let notes: string[];
let mailStatus: "sent" | "not_configured" | "failed" = "not_configured";
const H = 3_600_000;
const t0 = new Date("2027-02-01T12:00:00Z");
const at = (hours: number) => new Date(t0.getTime() + hours * H);
const deps = (): ResetDeps => ({
  rpc: pgliteRpc(db),
  notify: async (kind) => {
    notes.push(kind);
    return mailStatus;
  },
});
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const n = async (sql: string, params: unknown[] = []) => Number((await q<{ c: string }>(`select count(*) as c from (${sql}) x`, params))[0].c);
const audits = (user: string, type: string, requestId: string) =>
  n("select 1 from audit_events where actor_user_id = $1 and event_type = $2 and metadata->>'request_id' = $3", [user, type, requestId]);

beforeAll(async () => {
  db = await createDb();
  store = new PasskeyStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
});

/** A clean account with the check on and one proven passkey. */
async function withCheck(user: string) {
  await q("update passkey_reset_requests set status = 'cancelled' where user_id = $1 and status = 'pending'", [user]);
  await q("delete from passkey_reset_email_checks where user_id = $1", [user]);
  await store.setEnabled(user, false, t0);
  const rpc = pgliteRpc(db);
  await rpc("passkey_add_credential", { p_user: user, p_credential_id: `cred_${user}`, p_public_key: "AAAA", p_algorithm: -7 });
  await rpc("passkey_record_assertion", { p_user: user, p_credential_id: `cred_${user}`, p_new_count: 1 });
  expect(await store.setEnabled(user, true, new Date(t0.getTime() - H))).toBe("enabled");
}
const verifyEmail = (user: string, now = t0) => recordResetEmailVerification(pgliteRpc(db), user, now);

beforeEach(() => {
  notes = [];
  mailStatus = "not_configured";
});

describe("requesting a reset", () => {
  it("needs the emailed code, and the check being on", async () => {
    await withCheck(IDS.payer);
    expect(await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: t0 })).toEqual({ ok: false, reason: "email_not_verified" });
    await store.setEnabled(IDS.other, false, t0);
    await verifyEmail(IDS.other);
    expect(await requestReset(deps(), { userId: IDS.other, ipHash: "ip", now: t0 })).toEqual({ ok: false, reason: "not_enabled" });
    expect(await n("select 1 from passkey_reset_requests where user_id in ($1, $2)", [IDS.payer, IDS.other])).toBe(0);
    expect(notes).toEqual([]);
  });

  it("the proof is one use and expires after 15 minutes", async () => {
    await withCheck(IDS.payer);
    await verifyEmail(IDS.payer, t0);
    expect(await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: new Date(t0.getTime() + 16 * 60_000) })).toEqual({ ok: false, reason: "email_not_verified" });
    const ok = await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: new Date(t0.getTime() + 10 * 60_000) });
    expect(ok.ok).toBe(true);
    // the proof was spent: cancel, then a new request needs a new code
    expect(await cancelReset(pgliteRpc(db), { userId: IDS.payer, ipHash: "ip", now: at(1) })).toBe(true);
    expect(await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: at(1) })).toEqual({ ok: false, reason: "email_not_verified" });
  });

  it("a proof for one account does not start a reset for another", async () => {
    await withCheck(IDS.payer);
    await withCheck(IDS.recipient);
    await verifyEmail(IDS.recipient);
    expect(await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: t0 })).toEqual({ ok: false, reason: "email_not_verified" });
  });

  it("creates one pending reset due in 48 hours, emails honestly, and keeps the check enforced", async () => {
    await withCheck(IDS.payer);
    await verifyEmail(IDS.payer);
    const r = await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: t0 });
    expect(r).toMatchObject({ ok: true, notification: "not_configured" });
    const rid = r.ok ? r.requestId : "";
    expect(notes).toEqual(["request"]);
    const row = (await q<{ status: string; completes_at: string; request_notification: string }>("select status, completes_at::text, request_notification from passkey_reset_requests where id = $1", [rid]))[0];
    expect(row.status).toBe("pending");
    expect(new Date(row.completes_at).getTime()).toBe(at(48).getTime());
    expect(row.request_notification).toBe("not_configured");
    expect(await audits(IDS.payer, "passkey_reset_requested", rid)).toBe(1);
    // still on, still demanded at Send
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: true, credentials: 1 });
    const config = passkeyConfigFromAppUrl("https://paydeck.example")!;
    expect(await passkeySendGate({ store, config, now: () => at(10) }, { userId: IDS.payer, reference: "pay_aaaaaaaaaaaaaaaaaaaaaaaa", required: true, assertion: undefined })).toMatchObject({ ok: false, error: "passkey_required" });
    // a second request, even with a fresh code, is refused
    await verifyEmail(IDS.payer, at(1));
    expect(await requestReset(deps(), { userId: IDS.payer, ipHash: "ip", now: at(1) })).toEqual({ ok: false, reason: "already_pending" });
    expect(await n("select 1 from passkey_reset_requests where user_id = $1 and status = 'pending'", [IDS.payer])).toBe(1);
  });
});

describe("completing a reset", () => {
  async function pending(user: string) {
    await withCheck(user);
    await verifyEmail(user);
    const r = await requestReset(deps(), { userId: user, ipHash: "ip", now: t0 });
    if (!r.ok) throw new Error("fixture");
    notes = [];
    return r.requestId;
  }

  it("cannot complete before 48 hours; the check stays on", async () => {
    const id = await pending(IDS.payer);
    for (const h of [0, 1, 47.99]) expect(await completeReset(deps(), { requestId: id, ipHash: "x", now: at(h) })).toEqual({ ok: false, reason: "not_due" });
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: true, credentials: 1 });
    expect(await audits(IDS.payer, "passkey_reset_completed", id)).toBe(0);
    expect(notes).toEqual([]);
  });

  it("completes once after 48 hours: check off, credentials gone, nothing else changed, two emails total", async () => {
    const id = await pending(IDS.payer);
    const wallets = await q("select * from wallets where user_id = $1", [IDS.payer]);
    const profile = await q("select * from profiles where id = $1", [IDS.payer]);
    mailStatus = "sent";
    expect(await completeReset(deps(), { requestId: id, ipHash: "x", now: at(48) })).toEqual({ ok: true, notification: "sent" });
    expect(await store.state(IDS.payer)).toEqual({ enabled: false, credentials: 0, verified: 0 });
    expect(await q("select * from wallets where user_id = $1", [IDS.payer])).toEqual(wallets);
    expect(await q("select * from profiles where id = $1", [IDS.payer])).toEqual(profile);
    expect((await q<{ status: string; completion_notification: string }>("select status, completion_notification from passkey_reset_requests where id = $1", [id]))[0]).toEqual({ status: "completed", completion_notification: "sent" });
    expect(await audits(IDS.payer, "passkey_reset_completed", id)).toBe(1);
    expect(notes).toEqual(["completion"]);
    // a repeat finds nothing to do and writes nothing
    expect(await completeReset(deps(), { requestId: id, ipHash: "x", now: at(49) })).toEqual({ ok: false, reason: "not_pending" });
    expect(await audits(IDS.payer, "passkey_reset_completed", id)).toBe(1);
    expect(notes).toEqual(["completion"]);
  });

  it("does not touch other accounts", async () => {
    const id = await pending(IDS.payer);
    await withCheck(IDS.recipient);
    await completeReset(deps(), { requestId: id, ipHash: "x", now: at(48) });
    expect(await store.state(IDS.recipient)).toMatchObject({ enabled: true, credentials: 1 });
  });

  it("a cancelled reset never completes", async () => {
    const id = await pending(IDS.payer);
    expect(await cancelReset(pgliteRpc(db), { userId: IDS.payer, ipHash: "ip", now: at(5) })).toBe(true);
    expect(await cancelReset(pgliteRpc(db), { userId: IDS.payer, ipHash: "ip", now: at(5) })).toBe(false);
    expect(await completeReset(deps(), { requestId: id, ipHash: "x", now: at(60) })).toEqual({ ok: false, reason: "not_pending" });
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: true, credentials: 1 });
    expect(await audits(IDS.payer, "passkey_reset_cancelled", id)).toBe(1);
  });

  it("does nothing when the check was turned off by assertion after the request", async () => {
    const id = await pending(IDS.payer);
    await store.setEnabled(IDS.payer, false, at(2));
    expect(await completeReset(deps(), { requestId: id, ipHash: "x", now: at(48) })).toEqual({ ok: false, reason: "superseded" });
    expect(await audits(IDS.payer, "passkey_reset_completed", id)).toBe(0);
    expect(await audits(IDS.payer, "passkey_reset_superseded", id)).toBe(1);
  });

  it("does not turn off a check that was set up again after the request", async () => {
    const id = await pending(IDS.payer);
    await store.setEnabled(IDS.payer, false, at(2));
    const rpc = pgliteRpc(db);
    await rpc("passkey_add_credential", { p_user: IDS.payer, p_credential_id: "cred_new", p_public_key: "AAAA", p_algorithm: -7 });
    await rpc("passkey_record_assertion", { p_user: IDS.payer, p_credential_id: "cred_new", p_new_count: 1 });
    await store.setEnabled(IDS.payer, true, at(3));
    expect(await completeReset(deps(), { requestId: id, ipHash: "x", now: at(48) })).toEqual({ ok: false, reason: "superseded" });
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: true, credentials: 1 });
  });

  it("Settings completes a due reset on read, and shows a waiting one", async () => {
    await pending(IDS.payer);
    expect(await resetStatus(deps(), { userId: IDS.payer, now: at(10) })).toMatchObject({ completedNow: false, pending: { completesAt: expect.any(String) } });
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: true });
    expect(await resetStatus(deps(), { userId: IDS.payer, now: at(48) })).toEqual({ pending: null, completedNow: true });
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: false, credentials: 0 });
    expect(await resetStatus(deps(), { userId: IDS.payer, now: at(49) })).toEqual({ pending: null, completedNow: false });
  });

  it("the sweep completes only due resets and keeps going when one fails", async () => {
    await q("update passkey_reset_requests set status = 'cancelled' where status = 'pending'");
    const a = await pending(IDS.payer);
    await pending(IDS.recipient);
    expect(await sweepDueResets(deps(), { now: at(47) })).toEqual({ completed: 0, skipped: 0, failed: 0 });
    // a notification that throws does not undo or block completion
    const throwing: ResetDeps = { rpc: pgliteRpc(db), notify: async () => { throw new Error("smtp down"); } };
    expect(await sweepDueResets(throwing, { now: at(48) })).toEqual({ completed: 2, skipped: 0, failed: 0 });
    expect(await store.state(IDS.payer)).toMatchObject({ enabled: false });
    expect(await store.state(IDS.recipient)).toMatchObject({ enabled: false });
    expect((await q<{ completion_notification: string }>("select completion_notification from passkey_reset_requests where id = $1", [a]))[0].completion_notification).toBe("failed");
    const failing: ResetDeps = { rpc: async () => { throw new Error("db"); }, notify: async () => "sent" };
    await expect(sweepDueResets(failing, { now: at(48) })).rejects.toThrow();
  });
});

describe("access", () => {
  it("the tables and functions are not reachable by client roles", async () => {
    for (const role of ["anon", "authenticated"]) {
      await expect(db.transaction(async (tx) => { await tx.exec(`set local role ${role}`); await tx.query("select * from passkey_reset_requests"); })).rejects.toThrow();
      await expect(db.transaction(async (tx) => { await tx.exec(`set local role ${role}`); await tx.query("select public.passkey_reset_pending($1)", [IDS.payer]); })).rejects.toThrow();
    }
  });
});
