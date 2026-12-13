import { createHash, generateKeyPairSync, sign as nodeSign, randomBytes } from "node:crypto";
import { b64url, ES256, RS256 } from "@/lib/passkey/webauthn";

/** A software authenticator for tests: real key pairs, real signatures, WebAuthn shaped data. No browser, no device. */
export interface SoftAuthenticator {
  credentialId: string;
  algorithm: number;
  publicKeySpki: string;
  signCount: number;
  assert(opts: { challenge: string; origin: string; rpId: string; flags?: number; type?: string; crossOrigin?: boolean; signCount?: number }): {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  };
  register(opts: { challenge: string; origin: string }): { clientDataJSON: string };
}

export function softAuthenticator(algorithm: number = ES256): SoftAuthenticator {
  const pair =
    algorithm === RS256
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const auth: SoftAuthenticator = {
    credentialId: b64url.encode(randomBytes(32)),
    algorithm,
    publicKeySpki: b64url.encode(pair.publicKey.export({ type: "spki", format: "der" })),
    signCount: 0,
    assert(o) {
      const clientData = Buffer.from(JSON.stringify({ type: o.type ?? "webauthn.get", challenge: o.challenge, origin: o.origin, crossOrigin: o.crossOrigin ?? false }));
      const count = o.signCount ?? ++auth.signCount;
      const counter = Buffer.alloc(4);
      counter.writeUInt32BE(count);
      // UP | UV by default
      const authData = Buffer.concat([createHash("sha256").update(o.rpId).digest(), Buffer.from([o.flags ?? 0x05]), counter]);
      const signed = Buffer.concat([authData, createHash("sha256").update(clientData).digest()]);
      const signature = nodeSign("sha256", signed, pair.privateKey);
      return { clientDataJSON: b64url.encode(clientData), authenticatorData: b64url.encode(authData), signature: b64url.encode(signature) };
    },
    register(o) {
      return { clientDataJSON: b64url.encode(Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: o.challenge, origin: o.origin }))) };
    },
  };
  return auth;
}
