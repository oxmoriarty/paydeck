import "server-only";
import { passkeyResetCompletedEmail, passkeyResetRequestedEmail, sendSecurityEmail } from "@/lib/notify/security-email";
import { logError } from "@/lib/log";
import { StoreError } from "@/lib/payments/store";
import type { ResetDeps, ResetNotifier } from "@/lib/passkey/reset";
import { adminClient } from "@/lib/supabase/admin";

/** Postgres and PostgREST answers that mean "the migration is not applied": undefined function or table. */
const MISSING = new Set(["42883", "42P01", "PGRST202", "PGRST205"]);

/** The reset migration (20261231020000) is not applied. The feature is hidden and routes answer 404, never 500. */
export class ResetUnavailable extends Error {}

/** Like supabaseRpc, but a missing function or table becomes ResetUnavailable so callers can fail safe. */
export const resetRpc: ResetDeps["rpc"] = async (fn, args) => {
  const { data, error } = await adminClient().rpc(fn, args);
  if (error) {
    if (MISSING.has(error.code ?? "")) throw new ResetUnavailable();
    logError("passkey_reset_db_error", { fn, code: error.code });
    throw new StoreError(error.code === "23505" ? "unique_violation" : "db_error");
  }
  return data;
};

/** Sends to the email on the Auth account. Returns not_configured when SMTP is not set, never "sent". */
const notify: ResetNotifier = async (kind, info) => {
  const { data } = await adminClient().auth.admin.getUserById(info.userId);
  const to = data.user?.email;
  if (!to) return "failed";
  return sendSecurityEmail(kind === "request" ? passkeyResetRequestedEmail({ to, completesAt: info.completesAt ?? "" }) : passkeyResetCompletedEmail({ to }));
};

export function passkeyResetDeps(): ResetDeps {
  return { rpc: resetRpc, notify };
}
