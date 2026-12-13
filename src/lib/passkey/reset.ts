import type { DbRpc } from "../payments/store";
import type { NotifyStatus } from "../notify/security-email";

/**
 * Email confirmed reset of the Paydeck passkey check (SQL functions of 20261231020000_passkey_reset.sql).
 * The owner proves access to the registered email, waits 48 hours and the check then switches off. The check stays on and
 * enforced during the wait. Every rule is enforced again inside SQL, under a row lock.
 */
export const RESET_WAIT_HOURS = 48;

export type ResetNotifier = (kind: "request" | "completion", info: { userId: string; completesAt?: string }) => Promise<NotifyStatus>;
export type ResetDeps = { rpc: DbRpc; notify: ResetNotifier };

const iso = (d?: Date) => (d ? { p_now: d.toISOString() } : {});
const outcome = (r: unknown) => String((r as { outcome?: string } | null)?.outcome ?? "unknown");

async function notifyAndRecord(deps: ResetDeps, requestId: string, kind: "request" | "completion", info: Parameters<ResetNotifier>[1]): Promise<NotifyStatus> {
  let result: NotifyStatus;
  try {
    result = await deps.notify(kind, info);
  } catch {
    result = "failed";
  }
  try {
    await deps.rpc("passkey_reset_set_notification", { p_request_id: requestId, p_kind: kind, p_status: result });
  } catch {
    // The reset itself is already recorded. Only the note about the email is lost.
  }
  return result;
}

/** Called after the user entered the code Supabase Auth sent to the registered email. */
export async function recordResetEmailVerification(rpc: DbRpc, userId: string, now?: Date): Promise<void> {
  await rpc("passkey_reset_record_email_check", { p_user: userId, ...iso(now) });
}

export type RequestResetResult =
  | { ok: true; requestId: string; completesAt: string; notification: NotifyStatus }
  | { ok: false; reason: "not_enabled" | "already_pending" | "email_not_verified" };

export async function requestReset(deps: ResetDeps, a: { userId: string; ipHash: string; now?: Date }): Promise<RequestResetResult> {
  const r = (await deps.rpc("passkey_reset_request", { p_user: a.userId, p_ip_hash: a.ipHash, ...iso(a.now) })) as {
    outcome?: string;
    request_id?: string;
    completes_at?: string;
  } | null;
  if (r?.outcome !== "requested" || !r.request_id || !r.completes_at) {
    const reason = r?.outcome;
    return { ok: false, reason: reason === "not_enabled" || reason === "already_pending" ? reason : "email_not_verified" };
  }
  const notification = await notifyAndRecord(deps, r.request_id, "request", { userId: a.userId, completesAt: r.completes_at });
  return { ok: true, requestId: r.request_id, completesAt: r.completes_at, notification };
}

export async function cancelReset(rpc: DbRpc, a: { userId: string; ipHash: string; now?: Date }): Promise<boolean> {
  return outcome(await rpc("passkey_reset_cancel", { p_user: a.userId, p_ip_hash: a.ipHash, ...iso(a.now) })) === "cancelled";
}

export type CompleteResetResult =
  | { ok: true; notification: NotifyStatus }
  | { ok: false; reason: "not_pending" | "not_due" | "superseded" };

/** Completes a due reset. Returns not_due before the wait is over and not_pending when someone else completed or cancelled it. */
export async function completeReset(deps: ResetDeps, a: { requestId: string; ipHash: string; now?: Date }): Promise<CompleteResetResult> {
  const r = (await deps.rpc("passkey_reset_complete", { p_request_id: a.requestId, p_ip_hash: a.ipHash, ...iso(a.now) })) as { outcome?: string; user_id?: string } | null;
  if (r?.outcome === "completed" && r.user_id) {
    return { ok: true, notification: await notifyAndRecord(deps, a.requestId, "completion", { userId: r.user_id }) };
  }
  const reason = r?.outcome;
  return { ok: false, reason: reason === "not_due" || reason === "superseded" ? reason : "not_pending" };
}

export async function sweepDueResets(deps: ResetDeps, a: { now?: Date; limit?: number }): Promise<{ completed: number; skipped: number; failed: number }> {
  const ids = ((await deps.rpc("passkey_reset_due", { p_limit: a.limit ?? 50, ...iso(a.now) })) as string[] | null) ?? [];
  let completed = 0;
  let failed = 0;
  for (const id of ids) {
    // One failure must not stop the others. A failed one stays pending and the next sweep retries it.
    try {
      const r = await completeReset(deps, { requestId: id, ipHash: "scheduled", now: a.now });
      if (r.ok) completed += 1;
    } catch {
      failed += 1;
    }
  }
  return { completed, skipped: ids.length - completed, failed };
}

export type ResetStatus = { pending: null | { requestId: string; requestedAt: string; completesAt: string }; completedNow: boolean };

/**
 * What Settings shows. A reset whose wait is over is completed here first (atomically, the SQL re-checks), so the owner
 * does not depend on the daily job.
 */
export async function resetStatus(deps: ResetDeps, a: { userId: string; now?: Date }): Promise<ResetStatus> {
  const read = async () =>
    (await deps.rpc("passkey_reset_pending", { p_user: a.userId })) as { id?: string; requested_at?: string; completes_at?: string } | null;
  let p = await read();
  let completedNow = false;
  if (p?.id && p.completes_at && new Date(p.completes_at).getTime() <= (a.now ?? new Date()).getTime()) {
    const r = await completeReset(deps, { requestId: p.id, ipHash: "settings", now: a.now });
    completedNow = r.ok;
    p = await read();
  }
  return { pending: p?.id && p.requested_at && p.completes_at ? { requestId: p.id, requestedAt: p.requested_at, completesAt: p.completes_at } : null, completedNow };
}
