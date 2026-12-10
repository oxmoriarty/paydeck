import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = {
  user: { id: "u1", email: "a@example.test", email_confirmed_at: "2026-01-01", last_sign_in_at: new Date().toISOString() } as Record<string, unknown> | null,
  otpError: null as { code?: string } | null,
  verifiedUser: "u1",
  recordFails: false,
  rpcCalls: [] as string[],
  otpSent: 0,
};
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example", RATE_LIMIT_SECRET: "x".repeat(32) }) }));
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user, isEmailVerified: () => true }));
vi.mock("@/lib/supabase/server", () => ({
  sessionClient: async () => ({
    auth: {
      signInWithOtp: async () => {
        state.otpSent += 1;
        return { error: state.otpError };
      },
      verifyOtp: async () => ({ data: { user: { id: state.verifiedUser } }, error: null }),
    },
  }),
}));
vi.mock("@/server/payments", () => ({ supabaseRpc: async () => ({}) }));
vi.mock("@/server/services/wallet-change", () => ({
  recordEmailVerification: async () => {
    if (state.recordFails) throw Object.assign(new Error("db down"), { code: "XX000" });
  },
}));
const store = { current: null as unknown };
vi.mock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => store.current }));

import { POST as emailCode } from "@/app/api/wallet/recovery/email-code/route";
import { POST as emailVerify } from "@/app/api/wallet/recovery/email-verify/route";
import { MemoryRateLimitStore } from "@/lib/security/rate-limit";

const post = (body: unknown = {}, headers: Record<string, string> = {}) =>
  new Request("https://app.example/api/x", {
    method: "POST",
    headers: { origin: "https://app.example", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  store.current = new MemoryRateLimitStore();
  state.user = { id: "u1", email: "a@example.test", email_confirmed_at: "2026-01-01", last_sign_in_at: new Date().toISOString() };
  state.otpError = null;
  state.verifiedUser = "u1";
  state.recordFails = false;
  state.otpSent = 0;
});

describe("wallet recovery email routes", () => {
  it("email-code requires a signed in user", async () => {
    state.user = null;
    expect((await emailCode(post())).status).toBe(401);
  });

  it("email-code caps OTP emails per account even when x-forwarded-for rotates", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await emailCode(post({}, { "x-forwarded-for": `203.0.113.${i + 1}` }))).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(state.otpSent).toBe(3);
  });

  it("email-verify returns a plain 500 and does not claim success when recording fails", async () => {
    state.recordFails = true;
    const res = await emailVerify(post({ code: "123456" }));
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("ok");
  });

  it("email-verify rejects a code that belongs to another user and accepts a good one", async () => {
    state.verifiedUser = "other";
    expect((await emailVerify(post({ code: "123456" }))).status).toBe(400);
    state.verifiedUser = "u1";
    expect((await emailVerify(post({ code: "123456" }))).status).toBe(200);
  });
});
