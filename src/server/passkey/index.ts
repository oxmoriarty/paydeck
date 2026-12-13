import "server-only";
import { json } from "@/lib/api/respond";
import { passkeyConfigFromAppUrl, passkeySendGate, PasskeyStore, type AssertionBody, type PasskeyDeps, type PasskeyState } from "@/lib/passkey/service";
import { adminClient } from "@/lib/supabase/admin";
import { walletKindStrict } from "@/server/embedded";
import { supabaseRpc } from "@/server/payments";

export function passkeyStore(): PasskeyStore {
  return new PasskeyStore(supabaseRpc);
}

/** Relying party settings from NEXT_PUBLIC_APP_URL. Null when the app URL cannot be a WebAuthn origin (the feature then stays off). */
export function passkeyDeps(): PasskeyDeps | null {
  const config = passkeyConfigFromAppUrl(process.env.NEXT_PUBLIC_APP_URL);
  return config ? { store: passkeyStore(), config } : null;
}

export type PasskeyAvailability = { available: false } | { available: true; state: PasskeyState };

/** Postgres and PostgREST answers that mean "the migration is not applied": undefined function or table. */
const MISSING = new Set(["42883", "42P01", "PGRST202", "PGRST205"]);

/**
 * Reads the account's passkey state. `available: false` only when the migration is missing (or the app URL is unusable), so
 * accounts keep working before it is applied. Any other database problem throws, and callers refuse the send (fail closed).
 */
export async function passkeyAvailability(userId: string): Promise<PasskeyAvailability> {
  if (!passkeyDeps()) return { available: false };
  const { data, error } = await adminClient().rpc("passkey_state", { p_user: userId });
  if (error) {
    if (MISSING.has(error.code ?? "")) return { available: false };
    throw new Error("passkey_state_unreadable");
  }
  const r = data as { enabled?: boolean; credentials?: number; verified?: number } | null;
  return { available: true, state: { enabled: r?.enabled === true, credentials: Number(r?.credentials ?? 0), verified: Number(r?.verified ?? 0) } };
}

/**
 * Whether a send by this account needs a passkey assertion. Only an account whose wallet is embedded can have the check, and
 * only when the migration is applied and the owner turned it on. Throws when the state cannot be read for such an account.
 */
export async function sendCheckRequired(userId: string): Promise<boolean> {
  if ((await walletKindStrict(userId)) !== "embedded") return false;
  const a = await passkeyAvailability(userId);
  return a.available && a.state.enabled;
}

export type { AssertionBody };

/**
 * Enforces the Paydeck passkey check in front of a send. Returns null when the send may go on (the account has no check, or a
 * valid assertion bound to `reference` came with it), or the response to send back. Never returns null on a read problem for an
 * account that could have the check: a payment is refused with 503 instead of sent without it.
 */
export async function enforceSendCheck(userId: string, reference: string, assertion: AssertionBody | undefined): Promise<Response | null> {


  let required: boolean;
  try {
    required = await sendCheckRequired(userId);
  } catch {
    return json({ error: "unavailable", message: "The passkey check is not reachable right now. Nothing was sent. Try again later." }, 503);
  }
  if (!required) return null;
  const deps = passkeyDeps();
  if (!deps) return json({ error: "unavailable", message: "The passkey check is not available. Nothing was sent." }, 503);
  try {
    const gate = await passkeySendGate(deps, { userId, reference, required: true, assertion });
    return gate.ok ? null : json({ error: gate.error, message: gate.message }, gate.status);
  } catch {
    return json({ error: "unavailable", message: "The passkey check is not reachable right now. Nothing was sent. Try again later." }, 503);
  }
}
