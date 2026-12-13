/**
 * Whether passkey recovery can work in this browser, decided before a wallet is created so the person is not sent through a
 * passkey prompt that cannot succeed. Openfort derives the recovery key from the WebAuthn PRF extension, so a browser or
 * authenticator without PRF cannot use passkey recovery and password recovery is the fallback.
 *
 * Browsers that implement `PublicKeyCredential.getClientCapabilities()` say whether `extension:prf` is available. Others
 * give no answer, so passkey recovery is tried first and a PRF error from Openfort (see errors.ts) switches to password.
 * This is a hint, never a guarantee, and it is not tested in a real browser.
 */
export type CredentialGlobal = {
  PublicKeyCredential?: {
    getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
    isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
  };
};

export type PasskeySupport = "supported" | "unsupported" | "unknown";

export async function detectPasskeyRecovery(g: CredentialGlobal): Promise<PasskeySupport> {
  const pkc = g.PublicKeyCredential;
  if (!pkc) return "unsupported";
  try {
    if (typeof pkc.getClientCapabilities === "function") {
      const caps = await pkc.getClientCapabilities();
      if (caps["extension:prf"] === false) return "unsupported";
      if (caps["extension:prf"] === true) return "supported";
    }
  } catch {
    // A failing capability query is the same as no answer.
  }
  return "unknown";
}
