/** Browser side helpers for the "I've verified" step. Pure, no I/O of their own. */

export const NOT_VERIFIED_MESSAGE = "Not verified yet. Open the link in your email first.";
export const VERIFY_SIGNIN_FAILED_MESSAGE = "Email or password is incorrect.";

export type VerifySignIn = "ok" | "not_verified" | "failed";

type PasswordAuth = {
  signInWithPassword(c: { email: string; password: string }): PromiseLike<{ error: { code?: string; message?: string } | null }>;
};

/** Signs in with the credentials from the sign up form. Supabase refuses an unconfirmed address with "Email not confirmed". */
export async function signInAfterVerify(auth: PasswordAuth, email: string, password: string): Promise<VerifySignIn> {
  const { error } = await auth.signInWithPassword({ email: email.trim(), password });
  if (!error) return "ok";
  return error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message ?? "") ? "not_verified" : "failed";
}

/** Only the email is kept, so a reload can come back to the verify step. The password is never stored. */
export const SIGNUP_EMAIL_KEY = "paydeck.signup-email";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function rememberSignupEmail(store: Store | null, email: string): void {
  try {
    store?.setItem(SIGNUP_EMAIL_KEY, email);
  } catch {
    // Storage can be unavailable (private mode). The verify step then needs the email typed again.
  }
}

export function recallSignupEmail(store: Store | null): string {
  try {
    return store?.getItem(SIGNUP_EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function forgetSignupEmail(store: Store | null): void {
  try {
    store?.removeItem(SIGNUP_EMAIL_KEY);
  } catch {
    // Nothing to clear.
  }
}
