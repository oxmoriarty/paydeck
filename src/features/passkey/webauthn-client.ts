/**
 * Browser side of Paydeck's own passkey check (WebAuthn API only, no library). The server issues the challenge and verifies
 * every result. Nothing here is trusted: it only carries bytes between the authenticator and the server.
 * Not tested in a real browser.
 */
export type Purpose = "register" | "enable" | "send" | "disable";

export type Challenge = {
  challengeId: string;
  challenge: string;
  rpId: string;
  allowCredentials: string[];
  userHandle: string;
  timeoutMs: number;
};

export type AssertionBody = { challengeId: string; credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string };
export type RegistrationBody = { challengeId: string; credentialId: string; publicKey: string; algorithm: number; clientDataJSON: string };

export const PASSKEY_CANCELLED = "The passkey was not confirmed. Nothing was done.";

export function toB64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function webauthnSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined" && typeof navigator.credentials?.create === "function";
}

async function post<T>(url: string, body: unknown): Promise<{ ok: boolean; data: T & { message?: string } }> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as T & { message?: string } };
}

export async function requestChallenge(purpose: Purpose, reference?: string): Promise<Challenge> {
  const r = await post<Challenge>("/api/passkey/challenge", { purpose, ...(reference ? { reference } : {}) });
  if (!r.ok) throw new Error(r.data.message ?? "The passkey check could not start.");
  return r.data;
}

function cancelled(e: unknown): Error {
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "AbortError") return new Error(PASSKEY_CANCELLED);
  return e instanceof Error ? e : new Error("The passkey check failed.");
}

/** Creates a passkey bound to this site. The public key is read from the response (SPKI), as Paydeck stores nothing else. */
export async function createPasskey(ch: Challenge, existing: string[]): Promise<RegistrationBody> {
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: "Paydeck", id: ch.rpId },
        user: { id: fromB64url(ch.userHandle), name: "Paydeck wallet", displayName: "Paydeck wallet" },
        challenge: fromB64url(ch.challenge),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
        attestation: "none",
        excludeCredentials: existing.map((id) => ({ type: "public-key" as const, id: fromB64url(id) })),
        timeout: ch.timeoutMs,
      },
    });
  } catch (e) {
    throw cancelled(e);
  }
  const pk = cred as PublicKeyCredential | null;
  const response = pk?.response as AuthenticatorAttestationResponse | undefined;
  const key = response?.getPublicKey?.();
  const algorithm = response?.getPublicKeyAlgorithm?.();
  if (!pk || !response || !key || typeof algorithm !== "number") throw new Error("This browser cannot create a passkey that Paydeck can use.");
  return { challengeId: ch.challengeId, credentialId: toB64url(pk.rawId), publicKey: toB64url(key), algorithm, clientDataJSON: toB64url(response.clientDataJSON) };
}

/** Asks the person to confirm with a stored passkey. User verification is required (biometrics or device PIN). */
export async function getAssertion(ch: Challenge): Promise<AssertionBody> {
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.get({
      publicKey: {
        challenge: fromB64url(ch.challenge),
        rpId: ch.rpId,
        allowCredentials: ch.allowCredentials.map((id) => ({ type: "public-key" as const, id: fromB64url(id) })),
        userVerification: "required",
        timeout: ch.timeoutMs,
      },
    });
  } catch (e) {
    throw cancelled(e);
  }
  const pk = cred as PublicKeyCredential | null;
  const r = pk?.response as AuthenticatorAssertionResponse | undefined;
  if (!pk || !r) throw new Error(PASSKEY_CANCELLED);
  return {
    challengeId: ch.challengeId,
    credentialId: toB64url(pk.rawId),
    clientDataJSON: toB64url(r.clientDataJSON),
    authenticatorData: toB64url(r.authenticatorData),
    signature: toB64url(r.signature),
  };
}

/** One call for a send: a fresh challenge bound to the payment or refund reference, then the assertion. */
export async function passkeyAssertionForSend(reference: string): Promise<AssertionBody> {
  return getAssertion(await requestChallenge("send", reference));
}
