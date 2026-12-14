import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = { user: null as { id: string; email?: string } | null, result: "sent", sent: [] as { to: string; subject: string; text: string }[] };
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example/" }) }));
vi.mock("@/lib/notify/security-email", async (orig) => ({
  ...(await orig<typeof import("@/lib/notify/security-email")>()),
  sendSecurityEmail: async (m: { to: string; subject: string; text: string }) => {
    state.sent.push(m);
    return state.result;
  },
}));
const store = { current: null as unknown };
vi.mock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => store.current }));

import { POST } from "@/app/api/account/password-changed/route";
import { MemoryRateLimitStore } from "@/lib/security/rate-limit";

const req = (origin = "https://app.example") =>
  new Request("https://app.example/api/account/password-changed", { method: "POST", headers: { origin }, body: JSON.stringify({ to: "evil@example.test" }) });

beforeEach(() => {
  state.user = { id: "u1", email: "a@example.test" };
  state.result = "sent";
  state.sent = [];
  store.current = new MemoryRateLimitStore();
});

describe("password changed alert route", () => {
  it("requires a session", async () => {
    state.user = null;
    expect((await POST(req())).status).toBe(401);
    expect(state.sent).toHaveLength(0);
  });

  it("rejects a foreign origin", async () => {
    expect((await POST(req("https://evil.example"))).status).toBe(403);
  });

  it("emails the account address, ignoring the body, with the reset link", async () => {
    const res = await POST(req());
    expect(await res.json()).toEqual({ status: "sent" });
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0].to).toBe("a@example.test");
    expect(state.sent[0].text).toContain("https://app.example/reset-password");
    expect(state.sent[0].text).toContain("If this wasn't you");
  });

  it("reports not_configured honestly", async () => {
    state.result = "not_configured";
    expect(await (await POST(req())).json()).toEqual({ status: "not_configured" });
  });

  it("is rate limited per user", async () => {
    for (let i = 0; i < 3; i++) expect((await POST(req())).status).toBe(200);
    expect((await POST(req())).status).toBe(429);
    expect(state.sent).toHaveLength(3);
    state.user = { id: "u2", email: "b@example.test" };
    expect((await POST(req())).status).toBe(200);
  });
});

describe("reset form", () => {
  it("signs out other sessions and calls the route after updateUser, before the redirect", () => {
    const src = readFileSync("src/features/auth/reset-form.tsx", "utf8");
    const update = src.indexOf("auth.updateUser");
    const out = src.indexOf('signOut({ scope: "others" })');
    const call = src.indexOf("/api/account/password-changed");
    const redirect = src.indexOf('router.replace("/app")');
    expect(update).toBeGreaterThan(-1);
    expect(out).toBeGreaterThan(update);
    expect(call).toBeGreaterThan(update);
    expect(redirect).toBeGreaterThan(out);
    expect(redirect).toBeGreaterThan(call);
  });
});
