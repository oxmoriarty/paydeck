import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { b64url, checkClientData, checkRegistrationKey, ES256, parseAuthenticatorData, RS256, verifyAssertion } from "@/lib/passkey/webauthn";
import { softAuthenticator } from "../fixtures/webauthn";

const ORIGIN = "https://paydeck.example";
const RP = "paydeck.example";
const CH = b64url.encode(new Uint8Array(32).fill(9));

function expectFor(a: ReturnType<typeof softAuthenticator>, over: Partial<Parameters<typeof verifyAssertion>[1]> = {}) {
  return { challenge: CH, origin: ORIGIN, rpId: RP, publicKey: b64url.decode(a.publicKeySpki), algorithm: a.algorithm as typeof ES256, storedSignCount: 0, ...over };
}
const inputOf = (r: ReturnType<ReturnType<typeof softAuthenticator>["assert"]>) => ({
  clientDataJSON: b64url.decode(r.clientDataJSON),
  authenticatorData: b64url.decode(r.authenticatorData),
  signature: b64url.decode(r.signature),
});

describe("verifyAssertion", () => {
  for (const alg of [ES256, RS256]) {
    it(`accepts a valid assertion (${alg === ES256 ? "ES256" : "RS256"}) and returns the counter`, () => {
      const a = softAuthenticator(alg);
      const out = verifyAssertion(inputOf(a.assert({ challenge: CH, origin: ORIGIN, rpId: RP })), expectFor(a));
      expect(out).toEqual({ ok: true, signCount: 1 });
    });
  }

  it("rejects the wrong challenge, origin, type, relying party and cross origin framing", () => {
    const a = softAuthenticator();
    const base = { challenge: CH, origin: ORIGIN, rpId: RP };
    expect(verifyAssertion(inputOf(a.assert({ ...base, challenge: b64url.encode(new Uint8Array(32).fill(1)) })), expectFor(a))).toEqual({ ok: false, reason: "wrong_challenge" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, origin: "https://evil.example" })), expectFor(a))).toEqual({ ok: false, reason: "wrong_origin" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, type: "webauthn.create" })), expectFor(a))).toEqual({ ok: false, reason: "wrong_type" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, rpId: "evil.example" })), expectFor(a))).toEqual({ ok: false, reason: "wrong_rp" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, crossOrigin: true })), expectFor(a))).toEqual({ ok: false, reason: "cross_origin" });
  });

  it("requires user presence and user verification", () => {
    const a = softAuthenticator();
    const base = { challenge: CH, origin: ORIGIN, rpId: RP };
    expect(verifyAssertion(inputOf(a.assert({ ...base, flags: 0x04 })), expectFor(a))).toEqual({ ok: false, reason: "user_not_present" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, flags: 0x01 })), expectFor(a))).toEqual({ ok: false, reason: "user_not_verified" });
  });

  it("rejects a signature from another key and a tampered message", () => {
    const a = softAuthenticator();
    const b = softAuthenticator();
    const r = a.assert({ challenge: CH, origin: ORIGIN, rpId: RP });
    expect(verifyAssertion(inputOf(r), expectFor(b))).toEqual({ ok: false, reason: "signature_invalid" });
    const tampered = inputOf(r);
    tampered.authenticatorData = Uint8Array.from(tampered.authenticatorData).map((v, i) => (i === 36 ? v ^ 1 : v));
    expect(verifyAssertion(tampered, expectFor(a))).toEqual({ ok: false, reason: "signature_invalid" });
    expect(verifyAssertion({ ...inputOf(r), signature: new Uint8Array(70) }, expectFor(a)).ok).toBe(false);
  });

  it("detects a counter that did not increase when either side is above zero, and allows 0 and 0", () => {
    const a = softAuthenticator();
    const base = { challenge: CH, origin: ORIGIN, rpId: RP };
    expect(verifyAssertion(inputOf(a.assert({ ...base, signCount: 5 })), expectFor(a, { storedSignCount: 5 }))).toEqual({ ok: false, reason: "counter_regressed" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, signCount: 4 })), expectFor(a, { storedSignCount: 5 }))).toEqual({ ok: false, reason: "counter_regressed" });
    expect(verifyAssertion(inputOf(a.assert({ ...base, signCount: 6 })), expectFor(a, { storedSignCount: 5 }))).toEqual({ ok: true, signCount: 6 });
    expect(verifyAssertion(inputOf(a.assert({ ...base, signCount: 0 })), expectFor(a, { storedSignCount: 0 }))).toEqual({ ok: true, signCount: 0 });
  });

  it("rejects malformed inputs without throwing", () => {
    const a = softAuthenticator();
    const r = inputOf(a.assert({ challenge: CH, origin: ORIGIN, rpId: RP }));
    expect(verifyAssertion({ ...r, authenticatorData: new Uint8Array(10) }, expectFor(a))).toEqual({ ok: false, reason: "authenticator_data_invalid" });
    expect(verifyAssertion({ ...r, clientDataJSON: new TextEncoder().encode("not json") }, expectFor(a))).toEqual({ ok: false, reason: "client_data_invalid" });
    expect(verifyAssertion(r, expectFor(a, { publicKey: new Uint8Array([1, 2, 3]) }))).toEqual({ ok: false, reason: "key_invalid" });
  });
});

describe("checkClientData and checkRegistrationKey", () => {
  it("checks the create type, the challenge and the origin", () => {
    const a = softAuthenticator();
    const cd = b64url.decode(a.register({ challenge: CH, origin: ORIGIN }).clientDataJSON);
    expect(checkClientData(cd, { type: "webauthn.create", challenge: CH, origin: ORIGIN })).toEqual({ ok: true });
    expect(checkClientData(cd, { type: "webauthn.get", challenge: CH, origin: ORIGIN })).toEqual({ ok: false, reason: "wrong_type" });
    expect(checkClientData(cd, { type: "webauthn.create", challenge: "x", origin: ORIGIN })).toEqual({ ok: false, reason: "wrong_challenge" });
    expect(checkClientData(cd, { type: "webauthn.create", challenge: CH, origin: "https://x.example" })).toEqual({ ok: false, reason: "wrong_origin" });
  });

  it("accepts a P-256 key for ES256 and an RSA 2048 key for RS256 and nothing else", () => {
    const es = softAuthenticator(ES256);
    const rs = softAuthenticator(RS256);
    expect(checkRegistrationKey(b64url.decode(es.publicKeySpki), ES256)).toEqual({ ok: true, algorithm: ES256 });
    expect(checkRegistrationKey(b64url.decode(rs.publicKeySpki), RS256)).toEqual({ ok: true, algorithm: RS256 });
    expect(checkRegistrationKey(b64url.decode(es.publicKeySpki), RS256).ok).toBe(false);
    expect(checkRegistrationKey(b64url.decode(rs.publicKeySpki), ES256).ok).toBe(false);
    expect(checkRegistrationKey(b64url.decode(es.publicKeySpki), -8).ok).toBe(false);
    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey.export({ type: "spki", format: "der" });
    expect(checkRegistrationKey(new Uint8Array(p384), ES256).ok).toBe(false);
    const rsa1024 = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({ type: "spki", format: "der" });
    expect(checkRegistrationKey(new Uint8Array(rsa1024), RS256).ok).toBe(false);
    expect(checkRegistrationKey(new Uint8Array([0, 1]), ES256).ok).toBe(false);
  });

  it("parses authenticator data and rejects short input", () => {
    expect(parseAuthenticatorData(new Uint8Array(36))).toBeNull();
    const d = new Uint8Array(37);
    d[32] = 0x05;
    d[36] = 7;
    expect(parseAuthenticatorData(d)).toMatchObject({ flags: 5, signCount: 7 });
  });
});
