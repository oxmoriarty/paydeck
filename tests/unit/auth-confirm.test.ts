import { beforeEach, describe, expect, it, vi } from "vitest";

const verify = vi.fn();
const exchange = vi.fn();
const stateless = vi.fn();
const signOut = vi.fn();
const sessionClient = vi.fn(async () => ({ auth: { verifyOtp: verify, exchangeCodeForSession: exchange } }));
vi.mock("@/lib/supabase/server", () => ({
  sessionClient: () => sessionClient(),
  statelessClient: () => {
    stateless();
    return { auth: { verifyOtp: verify, signOut } };
  },
}));

import { GET as confirm } from "@/app/auth/confirm/route";
import { isAuthConfirmPath } from "@/lib/auth/confirm";

const HASH = "a".repeat(64);
const INV = "inv_" + "a".repeat(24);

describe("/auth/confirm", () => {
  beforeEach(() => {
    verify.mockReset();
    exchange.mockReset();
    stateless.mockReset();
    signOut.mockReset();
    signOut.mockResolvedValue({ error: null });
    sessionClient.mockClear();
  });
  const call = async (q: string) => (await confirm(new Request(`https://app.example/auth/confirm?${q}`) as never)).headers.get("location");

  it("recovery verifies the token hash and goes to the fixed update page, ignoring next", async () => {
    verify.mockResolvedValue({ error: null });
    expect(await call(`token_hash=${HASH}&type=recovery&next=/app`)).toBe("https://app.example/reset-password/update");
    expect(verify).toHaveBeenCalledWith({ token_hash: HASH, type: "recovery" });
    expect(exchange).not.toHaveBeenCalled();
  });

  it("signup and email confirmation show the verified page and never start a session in this browser", async () => {
    verify.mockResolvedValue({ error: null });
    for (const type of ["email", "signup"]) {
      expect(await call(`token_hash=${HASH}&type=${type}&next=${encodeURIComponent(`/i/${INV}`)}`)).toBe("https://app.example/auth/verified");
    }
    expect(verify).toHaveBeenCalledWith({ token_hash: HASH, type: "email" });
    // A cookie free client is used, so no session cookie can be set, and the session it created is revoked.
    expect(sessionClient).not.toHaveBeenCalled();
    expect(stateless).toHaveBeenCalledTimes(2);
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("a reused or expired signup link shows the already used result, without claiming the email is verified", async () => {
    verify.mockResolvedValue({ error: { name: "AuthApiError", message: "Email link is invalid or has expired" } });
    expect(await call(`token_hash=${HASH}&type=email`)).toBe("https://app.example/auth/verified?result=used");
    expect(signOut).not.toHaveBeenCalled();
    verify.mockRejectedValue(new Error("boom"));
    expect(await call(`token_hash=${HASH}&type=email`)).toBe("https://app.example/login?error=link");
  });

  it("an unsafe next never matters for signup links", async () => {
    verify.mockResolvedValue({ error: null });
    expect(await call(`token_hash=${HASH}&type=email&next=${encodeURIComponent("https://evil.example")}`)).toBe("https://app.example/auth/verified");
  });

  it("rejects an unknown type, a missing or malformed token without calling Supabase", async () => {
    for (const q of [`token_hash=${HASH}&type=admin`, `token_hash=${HASH}`, "type=recovery", "", "token_hash=short&type=recovery", `token_hash=${encodeURIComponent("a/../b".repeat(5))}&type=recovery`]) {
      expect(await call(q)).toBe("https://app.example/login?error=link");
    }
    expect(verify).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
    expect(stateless).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("an expired or used link goes to /login?error=link, also when verifyOtp throws", async () => {
    verify.mockResolvedValue({ error: { name: "AuthApiError", message: "Email link is invalid or has expired" } });
    expect(await call(`token_hash=${HASH}&type=recovery`)).toBe("https://app.example/login?error=link");
    verify.mockRejectedValue(new Error("boom"));
    expect(await call(`token_hash=${HASH}&type=recovery`)).toBe("https://app.example/login?error=link");
  });

  it("falls back to code exchange for a link from the old template", async () => {
    exchange.mockResolvedValue({ error: null });
    expect(await call("code=abcdefgh1234&next=%2Freset-password%2Fupdate")).toBe("https://app.example/reset-password/update");
    exchange.mockResolvedValue({ error: { name: "AuthPKCECodeVerifierMissingError", message: "PKCE code verifier not found in storage" } });
    expect(await call("code=abcdefgh1234")).toBe("https://app.example/login?error=browser");
    expect(verify).not.toHaveBeenCalled();
  });

  it("is exempt from the proxy refresh, and nothing else is", () => {
    expect(isAuthConfirmPath("/auth/confirm")).toBe(true);
    expect(isAuthConfirmPath("/auth/confirm/")).toBe(true);
    for (const p of ["/auth/confirmx", "/auth/confirm/evil", "/x/auth/confirm"]) expect(isAuthConfirmPath(p)).toBe(false);
  });
});
