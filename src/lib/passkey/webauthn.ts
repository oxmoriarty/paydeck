import { createHash, createPublicKey, verify as nodeVerify } from "node:crypto";

/**
 * Server side WebAuthn verification for Paydeck's own optional Send check. Written against the WebAuthn Level 2 steps for
 * "Verifying an authentication assertion" and the parts of "Registering a new credential" that Paydeck needs, with no library:
 * Paydeck stores only a credential id, an SPKI public key and a counter, never uses attestation, and supports two algorithms
 * (ES256 and RS256) that Node's crypto verifies directly. That keeps the verified surface to about a hundred lines and avoids
 * a CBOR and X.509 dependency tree. It is NOT a general WebAuthn server.
 *
 * Registration takes the public key from the browser (`AuthenticatorAttestationResponse.getPublicKey()`, SPKI DER) and does
 * not parse the attestation object. A key that does not belong to the credential cannot be used later, because enabling the
 * check requires one successful assertion with the stored key first (proof of possession, see service.ts).
 */
export const ES256 = -7;
export const RS256 = -257;
export type PasskeyAlgorithm = typeof ES256 | typeof RS256;

export const b64url = {
  encode: (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url"),
  decode: (s: string): Uint8Array => {
    if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not_base64url");
    return new Uint8Array(Buffer.from(s, "base64url"));
  },
};

export const sha256 = (data: Uint8Array | string): Buffer => createHash("sha256").update(data).digest();

export type ClientDataExpectation = { type: "webauthn.get" | "webauthn.create"; challenge: string; origin: string };

export type Failure =
  | "client_data_invalid"
  | "wrong_type"
  | "wrong_challenge"
  | "wrong_origin"
  | "cross_origin"
  | "authenticator_data_invalid"
  | "wrong_rp"
  | "user_not_present"
  | "user_not_verified"
  | "signature_invalid"
  | "counter_regressed"
  | "key_invalid";

/** Checks clientDataJSON: type, the exact challenge string issued, the exact app origin, and no cross origin framing. */
export function checkClientData(clientDataJSON: Uint8Array, expected: ClientDataExpectation): { ok: true } | { ok: false; reason: Failure } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientDataJSON));
  } catch {
    return { ok: false, reason: "client_data_invalid" };
  }
  if (typeof parsed !== "object" || parsed === null) return { ok: false, reason: "client_data_invalid" };
  const c = parsed as Record<string, unknown>;
  if (c.type !== expected.type) return { ok: false, reason: "wrong_type" };
  if (typeof c.challenge !== "string" || c.challenge !== expected.challenge) return { ok: false, reason: "wrong_challenge" };
  if (c.origin !== expected.origin) return { ok: false, reason: "wrong_origin" };
  if (c.crossOrigin === true) return { ok: false, reason: "cross_origin" };
  return { ok: true };
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;

export interface AuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
}

/** The fixed 37 byte prefix of authenticator data. Anything shorter is invalid. */
export function parseAuthenticatorData(data: Uint8Array): AuthenticatorData | null {
  if (data.length < 37) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { rpIdHash: data.subarray(0, 32), flags: data[32], signCount: view.getUint32(33, false) };
}

export interface AssertionInput {
  clientDataJSON: Uint8Array;
  authenticatorData: Uint8Array;
  signature: Uint8Array;
}

export interface AssertionExpectation {
  challenge: string;
  origin: string;
  rpId: string;
  /** SPKI DER of the stored credential public key. */
  publicKey: Uint8Array;
  algorithm: PasskeyAlgorithm;
  storedSignCount: number;
}

export type AssertionResult = { ok: true; signCount: number } | { ok: false; reason: Failure };

/**
 * Verifies an authentication assertion. User presence AND user verification are required: the point is a fresh check by the
 * person at the device, not a bare tap. The signature covers authenticatorData || SHA-256(clientDataJSON).
 */
export function verifyAssertion(input: AssertionInput, expected: AssertionExpectation): AssertionResult {
  const cd = checkClientData(input.clientDataJSON, { type: "webauthn.get", challenge: expected.challenge, origin: expected.origin });
  if (!cd.ok) return cd;
  const auth = parseAuthenticatorData(input.authenticatorData);
  if (!auth) return { ok: false, reason: "authenticator_data_invalid" };
  if (Buffer.compare(Buffer.from(auth.rpIdHash), sha256(expected.rpId)) !== 0) return { ok: false, reason: "wrong_rp" };
  if ((auth.flags & FLAG_UP) === 0) return { ok: false, reason: "user_not_present" };
  if ((auth.flags & FLAG_UV) === 0) return { ok: false, reason: "user_not_verified" };

  let key;
  try {
    key = createPublicKey({ key: Buffer.from(expected.publicKey), format: "der", type: "spki" });
  } catch {
    return { ok: false, reason: "key_invalid" };
  }
  const signed = Buffer.concat([input.authenticatorData, sha256(input.clientDataJSON)]);
  let valid = false;
  try {
    // ES256 signatures are DER encoded (Node's default for EC keys). RS256 is RSASSA-PKCS1-v1_5 with SHA-256.
    valid = nodeVerify("sha256", signed, key, Buffer.from(input.signature));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "signature_invalid" };

  // Clone detection. Many authenticators always report 0. When either side is above zero the counter must increase.
  if ((auth.signCount > 0 || expected.storedSignCount > 0) && auth.signCount <= expected.storedSignCount) return { ok: false, reason: "counter_regressed" };
  return { ok: true, signCount: auth.signCount };
}

/** Checks the key the browser reported at registration: a parseable SPKI key of the type the algorithm names. */
export function checkRegistrationKey(publicKey: Uint8Array, algorithm: number): { ok: true; algorithm: PasskeyAlgorithm } | { ok: false; reason: Failure } {
  if (algorithm !== ES256 && algorithm !== RS256) return { ok: false, reason: "key_invalid" };
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey), format: "der", type: "spki" });
    if (algorithm === ES256 && !(key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1")) return { ok: false, reason: "key_invalid" };
    if (algorithm === RS256 && !(key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048)) return { ok: false, reason: "key_invalid" };
    return { ok: true, algorithm };
  } catch {
    return { ok: false, reason: "key_invalid" };
  }
}
