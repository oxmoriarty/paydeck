import { beforeEach, describe, expect, it, vi } from "vitest";

const verify = vi.fn();
const exchange = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ sessionClient: async () => ({ auth: { verifyOtp: verify, exchangeCodeForSession: exchange } }) }));

import { GET as confirm } from "@/app/auth/confirm/route";
import { isAuthConfirmPath } from "@/lib/auth/confirm";

const HASH = "a".repeat(64);
const INV = "inv_" + "a".repeat(24);

describe("/auth/confirm", () => {
  beforeEach(() => {
    verify.mockReset();
    exchange.mockReset();
  });
  const call = async (q: string) => (await confirm(new Request(`https://app.example/auth/confirm?${q}`) as never)).headers.get("location");

  it("recovery verifies the token hash and goes to the fixed update page, ignoring next", async () => {
    verify.mockResolvedValue({ error: null });
    expect(await call(`token_hash=${HASH}&type=recovery&next=/app`)).toBe("https://app.example/reset-password/update");
    expect(verify).toHaveBeenCalledWith({ token_hash: HASH, type: "recovery" });
    expect(exchange).not.toHaveBeenCalled();
  });

  it("signup and email confirmation continue through /signup with a validated next", async () => {
    verify.mockResolvedValue({ error: null });
    expect(await call(`token_hash=${HASH}&type=email`)).toBe("https://app.example/signup");
    expect(await call(`token_hash=${HASH}&type=signup&next=${encodeURIComponent(`/i/${INV}`)}`)).toBe(`https://app.example/signup?next=%2Fi%2F${INV}`);
  });

  it("never follows an unsafe next", async () => {
    verify.mockResolvedValue({ error: null });
    for (const n of ["https://evil.example", "//evil.example", "/\\evil", "/admin", "/login", "javascript:alert(1)"]) {
      expect(await call(`token_hash=${HASH}&type=email&next=${encodeURIComponent(n)}`)).toBe("https://app.example/signup");
    }
  });

  it("rejects an unknown type, a missing or malformed token without calling Supabase", async () => {
    for (const q of [`token_hash=${HASH}&type=admin`, `token_hash=${HASH}`, "type=recovery", "", "token_hash=short&type=recovery", `token_hash=${encodeURIComponent("a/../b".repeat(5))}&type=recovery`]) {
      expect(await call(q)).toBe("https://app.example/login?error=link");
    }
    expect(verify).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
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
