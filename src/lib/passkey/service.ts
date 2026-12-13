import { createHash, randomBytes } from "node:crypto";
import type { DbRpc } from "../payments/store";
import { b64url, checkClientData, checkRegistrationKey, verifyAssertion, type Failure, type PasskeyAlgorithm } from "./webauthn";

/** How long a challenge can be used after it was issued. Long enough for one prompt, short enough to be useless later. */
export const CHALLENGE_TTL_SECONDS = 180;

export type Purpose = "register" | "enable" | "send" | "disable";

export interface PasskeyConfig {
  /** Origin of the app, for example https://paydeckapp.vercel.app. Exact match against clientDataJSON.origin. */
  origin: string;
  /** Relying party id: the host name of the origin. Credentials work only on this host. */
  rpId: string;
}

/** Derives the relying party settings from NEXT_PUBLIC_APP_URL. Returns null for a value that cannot be a WebAuthn origin. */
export function passkeyConfigFromAppUrl(appUrl: string | undefined): PasskeyConfig | null {
  try {
    const u = new URL((appUrl ?? "").trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
    return { origin: u.origin, rpId: u.hostname };
  } catch {
    return null;
  }
}

export type PasskeyState = { enabled: boolean; credentials: number; verified: number };

/** Typed wrapper over the SQL functions of 20261231010000_passkey_send_check.sql. */
export class PasskeyStore {
  constructor(private rpc: DbRpc) {}

  async state(userId: string): Promise<PasskeyState> {
    const r = (await this.rpc("passkey_state", { p_user: userId })) as { enabled?: boolean; credentials?: number; verified?: number } | null;
    return { enabled: r?.enabled === true, credentials: Number(r?.credentials ?? 0), verified: Number(r?.verified ?? 0) };
  }

  /** True when the database has the passkey tables and functions (the migration is applied). */
  async available(userId: string): Promise<boolean> {
    try {
      await this.rpc("passkey_state", { p_user: userId });
      return true;
    } catch {
      return false;
    }
  }

  async credentialIds(userId: string): Promise<string[]> {
    const r = (await this.rpc("passkey_list_credentials", { p_user: userId })) as unknown;
    return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : [];
  }

  async credential(userId: string, credentialId: string) {
    return (await this.rpc("passkey_get_credential", { p_user: userId, p_credential_id: credentialId })) as {
      credential_id: string;
      public_key: string;
      algorithm: number;
      sign_count: number | string;
      verified: boolean;
    } | null;
  }

  async issue(userId: string, purpose: Purpose, binding: string, challengeHash: string, ttlSeconds: number, now: Date) {
    return (await this.rpc("passkey_issue_challenge", {
      p_user: userId,
      p_purpose: purpose,
      p_binding: binding,
      p_challenge_hash: challengeHash,
      p_ttl_seconds: ttlSeconds,
      p_now: now.toISOString(),
    })) as string | null;
  }

  async consume(id: string, userId: string, purpose: Purpose, binding: string, challengeHash: string, now: Date) {
    return (await this.rpc("passkey_consume_challenge", {
      p_id: id,
      p_user: userId,
      p_purpose: purpose,
      p_binding: binding,
      p_challenge_hash: challengeHash,
      p_now: now.toISOString(),
    })) as boolean;
  }

  async addCredential(userId: string, credentialId: string, publicKey: string, algorithm: number) {
    return ((await this.rpc("passkey_add_credential", { p_user: userId, p_credential_id: credentialId, p_public_key: publicKey, p_algorithm: algorithm })) as { outcome: "added" | "exists" | "limit" }).outcome;
  }

  async recordAssertion(userId: string, credentialId: string, signCount: number, now: Date) {
    return (await this.rpc("passkey_record_assertion", { p_user: userId, p_credential_id: credentialId, p_new_count: signCount, p_now: now.toISOString() })) as boolean;
  }

  async setEnabled(userId: string, enabled: boolean, now: Date) {
    return ((await this.rpc("passkey_set_enabled", { p_user: userId, p_enabled: enabled, p_now: now.toISOString() })) as { outcome: "enabled" | "disabled" | "no_verified_credential" }).outcome;
  }
}

export interface PasskeyDeps {
  store: PasskeyStore;
  config: PasskeyConfig;
  now?: () => Date;
  /** Random bytes for challenges. Replaceable in tests only. */
  random?: (n: number) => Uint8Array;
}

const nowOf = (d: PasskeyDeps) => (d.now ?? (() => new Date()))();
const hashChallenge = (challenge: string) => createHash("sha256").update(challenge).digest("hex");

export type ChallengeIssued = {
  challengeId: string;
  /** base64url, 32 random bytes. The browser passes it to navigator.credentials unchanged. */
  challenge: string;
  rpId: string;
  allowCredentials: string[];
  /** base64url of the account id bytes, the WebAuthn user handle used when registering. */
  userHandle: string;
  timeoutMs: number;
};

export type Refused = { ok: false; status: number; error: string; message: string };
const refuse = (status: number, error: string, message: string): Refused => ({ ok: false, status, error, message });

const SEND_FAILED = refuse(403, "passkey_failed", "The passkey check failed. Nothing was sent.");

/** The binding for a purpose. Only a send is bound to a payment or refund reference. */
export function bindingFor(purpose: Purpose, reference: string | undefined): string | null {
  if (purpose === "send") return reference && /^(pay|ref)_[A-Za-z0-9_-]{20,40}$/.test(reference) ? reference : null;
  return "";
}

/** The account id (a UUID) as 16 bytes, base64url. Stable per account and not secret from its owner. */
export function userHandleOf(userId: string): string {
  return b64url.encode(Buffer.from(userId.replace(/-/g, ""), "hex"));
}

export async function issueChallenge(deps: PasskeyDeps, input: { userId: string; purpose: Purpose; reference?: string }): Promise<ChallengeIssued | Refused> {
  const binding = bindingFor(input.purpose, input.reference);
  if (binding === null) return refuse(400, "invalid_request", "The request is not valid.");
  const ids = await deps.store.credentialIds(input.userId);
  // Sending, disabling and enabling need an existing credential. Registering does not (it adds one).
  if (input.purpose !== "register" && ids.length === 0) return refuse(409, "no_passkey", "No passkey is set up for this account.");
  const challenge = b64url.encode((deps.random ?? randomBytes)(32));
  const id = await deps.store.issue(input.userId, input.purpose, binding, hashChallenge(challenge), CHALLENGE_TTL_SECONDS, nowOf(deps));
  if (!id) return refuse(429, "rate_limited", "Too many attempts. Try again later.");
  return { challengeId: id, challenge, rpId: deps.config.rpId, allowCredentials: input.purpose === "register" ? [] : ids, userHandle: userHandleOf(input.userId), timeoutMs: CHALLENGE_TTL_SECONDS * 1000 };
}

export type AssertionBody = { challengeId: string; credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string };
export type RegistrationBody = { challengeId: string; credentialId: string; publicKey: string; algorithm: number; clientDataJSON: string };

/** Client data challenge string, read without trusting anything else in it. */
function challengeOf(clientDataJSONb64: string): string | null {
  try {
    const parsed = JSON.parse(Buffer.from(clientDataJSONb64, "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof parsed.challenge === "string" ? parsed.challenge : null;
  } catch {
    return null;
  }
}

/**
 * Verifies one assertion for (account, purpose, binding). The challenge is consumed first, so it works once. A failure of any
 * kind gives the same answer and nothing about which check failed. Returns the verified credential id on success.
 */
export async function verifyPasskeyAssertion(
  deps: PasskeyDeps,
  input: { userId: string; purpose: Exclude<Purpose, "register">; binding: string; body: AssertionBody },
): Promise<{ ok: true; credentialId: string } | Refused> {
  const challenge = challengeOf(input.body.clientDataJSON);
  if (!challenge) return SEND_FAILED;
  const now = nowOf(deps);
  const consumed = await deps.store.consume(input.body.challengeId, input.userId, input.purpose, input.binding, hashChallenge(challenge), now);
  if (!consumed) return SEND_FAILED;
  const cred = await deps.store.credential(input.userId, input.body.credentialId);
  if (!cred) return SEND_FAILED;
  let result;
  try {
    result = verifyAssertion(
      { clientDataJSON: b64url.decode(input.body.clientDataJSON), authenticatorData: b64url.decode(input.body.authenticatorData), signature: b64url.decode(input.body.signature) },
      {
        challenge,
        origin: deps.config.origin,
        rpId: deps.config.rpId,
        publicKey: b64url.decode(cred.public_key),
        algorithm: cred.algorithm as PasskeyAlgorithm,
        storedSignCount: Number(cred.sign_count),
      },
    );
  } catch {
    return SEND_FAILED;
  }
  if (!result.ok) return SEND_FAILED;
  if (!(await deps.store.recordAssertion(input.userId, input.body.credentialId, result.signCount, now))) return SEND_FAILED;
  return { ok: true, credentialId: input.body.credentialId };
}

/** Stores a newly created passkey. It is not usable for the check until it has passed one assertion (enablePasskeyCheck). */
export async function registerPasskey(deps: PasskeyDeps, input: { userId: string; body: RegistrationBody }): Promise<{ ok: true } | Refused> {
  const challenge = challengeOf(input.body.clientDataJSON);
  if (!challenge) return refuse(400, "invalid_request", "The request is not valid.");
  const consumed = await deps.store.consume(input.body.challengeId, input.userId, "register", "", hashChallenge(challenge), nowOf(deps));
  if (!consumed) return refuse(403, "passkey_failed", "The passkey could not be set up. Try again.");
  let publicKey: Uint8Array;
  let clientData: Uint8Array;
  try {
    publicKey = b64url.decode(input.body.publicKey);
    clientData = b64url.decode(input.body.clientDataJSON);
    b64url.decode(input.body.credentialId);
  } catch {
    return refuse(400, "invalid_request", "The request is not valid.");
  }
  const cd = checkClientData(clientData, { type: "webauthn.create", challenge, origin: deps.config.origin });
  const key = checkRegistrationKey(publicKey, input.body.algorithm);
  if (!cd.ok || !key.ok) return refuse(403, "passkey_failed", "The passkey could not be set up. Try again.");
  const outcome = await deps.store.addCredential(input.userId, input.body.credentialId, input.body.publicKey, key.algorithm);
  if (outcome === "limit") return refuse(409, "passkey_limit", "This account already has the most passkeys it can hold.");
  if (outcome === "exists") return refuse(409, "passkey_exists", "That passkey is already registered.");
  return { ok: true };
}

/** Turns the check on after one successful assertion with the new passkey (proof that the stored key is the real one). */
export async function enablePasskeyCheck(deps: PasskeyDeps, input: { userId: string; body: AssertionBody }): Promise<{ ok: true } | Refused> {
  const proven = await verifyPasskeyAssertion(deps, { userId: input.userId, purpose: "enable", binding: "", body: input.body });
  if (!proven.ok) return proven;
  const outcome = await deps.store.setEnabled(input.userId, true, nowOf(deps));
  return outcome === "enabled" ? { ok: true } : refuse(409, "no_passkey", "No passkey is set up for this account.");
}

/**
 * A fresh passkey confirmation with no side effect, used right before a key is shown (Settings, Export key). It reuses the
 * "enable" challenge purpose so no new database purpose is needed: the challenge is single use, tied to this account and expires.
 */
export async function confirmPasskeyNow(deps: PasskeyDeps, input: { userId: string; body: AssertionBody }): Promise<{ ok: true } | Refused> {
  const proven = await verifyPasskeyAssertion(deps, { userId: input.userId, purpose: "enable", binding: "", body: input.body });
  return proven.ok ? { ok: true } : proven;
}

/** Turning the check off needs a successful passkey check first. It also removes the stored passkeys. */
export async function disablePasskeyCheck(deps: PasskeyDeps, input: { userId: string; body: AssertionBody }): Promise<{ ok: true } | Refused> {
  const proven = await verifyPasskeyAssertion(deps, { userId: input.userId, purpose: "disable", binding: "", body: input.body });
  if (!proven.ok) return proven;
  await deps.store.setEnabled(input.userId, false, nowOf(deps));
  return { ok: true };
}

/**
 * The gate in front of a send (payment execute, refund submit). `required` says whether this account has the check on.
 * When it is on, a valid assertion bound to this reference must come with the request. When it is off, nothing changes.
 */
export async function passkeySendGate(
  deps: PasskeyDeps,
  input: { userId: string; reference: string; required: boolean; assertion: AssertionBody | undefined },
): Promise<{ ok: true } | Refused> {
  if (!input.required) return { ok: true };
  if (!input.assertion) return refuse(403, "passkey_required", "Confirm with your passkey to send.");
  const r = await verifyPasskeyAssertion(deps, { userId: input.userId, purpose: "send", binding: input.reference, body: input.assertion });
  return r.ok ? { ok: true } : r;
}

export type { Failure };
