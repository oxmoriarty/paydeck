import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = {
  user: null as { id: string } | null,
  stage: "complete",
  stored: "USD",
  sets: [] as string[],
};
vi.mock("@/server/services/session", () => ({ currentUser: async () => state.user }));
vi.mock("@/server/services/onboarding", () => ({ onboardingState: async () => ({ stage: state.stage }) }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));
vi.mock("@/server/payments", () => ({
  supabaseRpc: async (fn: string, args: Record<string, unknown>) => {
    if (fn === "get_preferred_currency") return state.stored;
    if (fn === "set_preferred_currency") {
      state.sets.push(String(args.p_currency));
      state.stored = String(args.p_currency);
      return { outcome: "updated" };
    }
    throw new Error(`unexpected ${fn}`);
  },
}));

import { GET, PATCH } from "@/app/api/account/preferences/route";
import { preferredCurrency } from "@/server/account";
import { preferencesSchema } from "@/lib/account/preferences";

const patch = (body: unknown, origin = "https://app.example") =>
  new Request("https://app.example/api/account/preferences", { method: "PATCH", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });

beforeEach(() => {
  state.user = { id: "u1" };
  state.stage = "complete";
  state.stored = "USD";
  state.sets = [];
});

describe("preferences route", () => {
  it("requires a session and a completed account", async () => {
    state.user = null;
    expect((await GET()).status).toBe(401);
    expect((await PATCH(patch({ currency: "EUR" }))).status).toBe(401);
    state.user = { id: "u1" };
    state.stage = "needs_wallet";
    expect((await GET()).status).toBe(403);
    expect((await PATCH(patch({ currency: "EUR" }))).status).toBe(403);
    expect(state.sets).toEqual([]);
  });

  it("reads the stored currency and updates it", async () => {
    expect(await (await GET()).json()).toEqual({ currency: "USD" });
    const res = await PATCH(patch({ currency: "NGN" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ currency: "NGN" });
    expect(await preferredCurrency("u1")).toBe("NGN");
  });

  it("rejects unsupported currencies, extra fields and cross origin requests", async () => {
    for (const body of [{ currency: "GBP" }, { currency: "usd" }, {}, { currency: "EUR", userId: "u2" }, null]) {
      expect((await PATCH(patch(body))).status).toBe(400);
    }
    expect((await PATCH(patch({ currency: "EUR" }, "https://evil.example"))).status).toBe(403);
    expect(state.sets).toEqual([]);
    expect(preferencesSchema.safeParse({ currency: "EUR" }).success).toBe(true);
  });

  it("falls back to USD when the stored value is unrecognised", async () => {
    state.stored = "XXX";
    expect(await preferredCurrency("u1")).toBe("USD");
  });
});
