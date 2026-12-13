import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/wallet-change/guard", () => ({
  guardWalletChange: async () => ({ user: { id: "u1", email: "a@example.test" }, ipHash: "ip" }),
}));
vi.mock("@/server/embedded", () => ({ walletKindFor: async () => "embedded" }));
vi.mock("@/server/passkey", () => ({ passkeyAvailability: async () => ({ available: true }) }));
vi.mock("@/server/passkey/reset", () => ({
  ResetUnavailable: class extends Error {},
  resetRpc: async () => ({}),
}));
vi.mock("@/lib/passkey/reset", () => ({ cancelReset: async () => true }));
const store = { current: null as unknown };
vi.mock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => store.current }));

import { POST as cancel } from "@/app/api/passkey/reset/cancel/route";
import { guardPasskeyReset } from "@/server/passkey/reset-guard";
import { MemoryRateLimitStore } from "@/lib/security/rate-limit";

const req = () => new Request("https://app.example/api/x", { method: "POST", headers: { origin: "https://app.example" }, body: "{}" });

beforeEach(() => {
  store.current = new MemoryRateLimitStore();
});

describe("passkey reset cancel rate limit", () => {
  it("other reset calls stop at 10 per window, but cancel still works afterwards", async () => {
    for (let i = 0; i < 10; i++) expect(await guardPasskeyReset(req())).not.toBeInstanceOf(Response);
    const blocked = await guardPasskeyReset(req());
    expect(blocked).toBeInstanceOf(Response);
    expect((blocked as Response).status).toBe(429);
    const res = await cancel(req());
    expect(res.status).toBe(200);
  });

  it("cancel has its own ceiling", async () => {
    for (let i = 0; i < 30; i++) expect((await cancel(req())).status).toBe(200);
    expect((await cancel(req())).status).toBe(429);
  });
});
