import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  forgetSignupEmail,
  recallSignupEmail,
  rememberSignupEmail,
  signInAfterVerify,
  SIGNUP_EMAIL_KEY,
} from "@/lib/auth/verify-signin";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const onboarding = read("src/features/onboarding/onboarding.tsx");
const verifyStep = onboarding.slice(onboarding.indexOf("function VerifyStep"), onboarding.indexOf("function UsernameStep"));

const auth = (error: { code?: string; message?: string } | null) => ({ signInWithPassword: vi.fn(async () => ({ error })) });

describe("I've verified sign in", () => {
  it("signs in with the in memory credentials and reports ok", async () => {
    const a = auth(null);
    expect(await signInAfterVerify(a, " me@example.com ", "pw-in-memory")).toBe("ok");
    expect(a.signInWithPassword).toHaveBeenCalledWith({ email: "me@example.com", password: "pw-in-memory" });
  });

  it("an unconfirmed email is reported as not verified yet", async () => {
    expect(await signInAfterVerify(auth({ code: "email_not_confirmed", message: "x" }), "a@b.co", "p")).toBe("not_verified");
    expect(await signInAfterVerify(auth({ message: "Email not confirmed" }), "a@b.co", "p")).toBe("not_verified");
  });

  it("any other error is a plain failure", async () => {
    expect(await signInAfterVerify(auth({ code: "invalid_credentials", message: "Invalid login credentials" }), "a@b.co", "p")).toBe("failed");
  });

  it("stores only the email, never the password, and clears it", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
    rememberSignupEmail(store, "me@example.com");
    expect([...data.keys()]).toEqual([SIGNUP_EMAIL_KEY]);
    expect(recallSignupEmail(store)).toBe("me@example.com");
    forgetSignupEmail(store);
    expect(recallSignupEmail(store)).toBe("");
    expect(recallSignupEmail(null)).toBe("");
  });
});

describe("verify step", () => {
  it("shows the button while the password is in memory, and a password field with Continue after a reload", () => {
    expect(verifyStep).toContain("{password ? (");
    expect(verifyStep).toContain("I&apos;ve verified");
    expect(verifyStep).toContain('id="verify-password"');
    expect(verifyStep).toContain('id="verify-email"');
    expect(verifyStep).toContain("Continue");
    expect(verifyStep).toContain("NOT_VERIFIED_MESSAGE");
  });

  it("advances by refreshing the server page, which recomputes the step from the new session", () => {
    expect(onboarding).toContain("onVerified");
    expect(read("src/app/signup/page.tsx")).toContain("<Onboarding key={stage}");
  });

  it("never writes the password to storage or logs", () => {
    expect(onboarding).not.toMatch(/(localStorage|sessionStorage|console)[^;]*password/i);
    expect(onboarding).toContain("rememberSignupEmail(sessionStorage_(), e)");
    expect(read("src/lib/auth/verify-signin.ts")).not.toMatch(/setItem\([^)]*password/);
  });
});

describe("resume onboarding", () => {
  it("login sends every successful sign in through /signup, which resumes the step or forwards", () => {
    const form = read("src/features/auth/login-form.tsx");
    expect(form.match(/router\.replace\(signupUrlFor\(returnTo\)\)/g)).toHaveLength(2);
    expect(form).not.toContain("router.replace(returnTo)");
  });

  it("an already signed in visitor with an unfinished account is sent to /signup, keeping the destination", () => {
    const page = read("src/app/login/page.tsx");
    expect(page).toContain('(await onboardingState(user)).stage !== "complete"');
    expect(page).toContain("redirect(signupUrlFor(forward))");
  });

  it("protected app pages use requireAccount, which redirects an unfinished account to /signup with the destination", () => {
    for (const f of ["page", "activity/page", "pay/page", "receive/page", "settings/page", "tokens/page", "deposit/page"]) {
      expect(read(`src/app/app/${f}.tsx`)).toContain("requireAccount()");
    }
    const guard = read("src/server/services/page-auth.ts");
    expect(guard).toContain('state.stage !== "complete") redirect(signupUrlFor(here))');
  });
});
