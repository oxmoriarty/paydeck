import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { logError } from "@/lib/log";

export type AuditEventType =
  | "profile_created"
  | "wallet_linked"
  | "wallet_replace_failed"
  | "wallet_recovery_failed"
  | "login_success"
  | "login_failed"
  | "wallet_challenge_issued"
  | "wallet_verify_failed"
  | "rate_limited"
  | "refund_created"
  | "refund_state"
  | "passkey_check_enabled"
  | "passkey_check_disabled"
  | "passkey_reset_requested"
  | "passkey_reset_cancelled"
  | "passkey_reset_completed"
  | "passkey_reset_superseded"
  | "passkey_reset_failed";

/**
 * Appends an audit event. Metadata must never contain passwords, signatures, nonces,
 * emails or tokens. Failures are logged without payload and never block the request.
 */
export async function recordAudit(event: {
  type: AuditEventType;
  actorUserId?: string | null;
  ipHash?: string;
  metadata?: Record<string, string | number | boolean | null>;
}): Promise<void> {
  const { error } = await adminClient().from("audit_events").insert({
    event_type: event.type,
    actor_user_id: event.actorUserId ?? null,
    ip_hash: event.ipHash ?? null,
    metadata: event.metadata ?? {},
  });
  if (error) logError("audit_write_failed", { type: event.type, code: error.code });
}
