import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = {
  user: null as { id: string } | null,
  stage: "complete",
  stored: "USD",
  sets: [] as string[],
  /** Null stands for a database where the migration has not been applied: the function does not exist. */
  recipientGets: "send_as_is" as string | null,
  recipientSets: [] as string[],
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
    if (fn === "get_recipient_gets_default") {
      if (state.recipientGets === null) throw new Error("function does not exist");
      return state.recipientGets;
    }
    if (fn === "set_recipient_gets_default") {
      if (state.recipientGets === null) throw new Error("function does not exist");
      state.recipientSets.push(String(args.p_value));
      state.recipientGets = String(args.p_value);
      return { outcome: "updated" };
    }
    throw new Error(`unexpected ${fn}`);
  },
}));

import { GET, PATCH } from "@/app/api/account/preferences/route";
import { preferenceStore, preferredCurrency, recipientGetsDefault } from "@/server/account";
import { preferencesSchema } from "@/lib/account/preferences";

const patch = (body: unknown, origin = "https://app.example") =>
  new Request("https://app.example/api/account/preferences", { method: "PATCH", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });

beforeEach(() => {
  state.user = { id: "u1" };
  state.stage = "complete";
  state.stored = "USD";
  state.sets = [];
  state.recipientGets = "send_as_is";
  state.recipientSets = [];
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
    expect(await (await GET()).json()).toEqual({ currency: "USD", recipientGets: "send_as_is" });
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

  it("saves the recipient-gets default and returns it", async () => {
    const res = await PATCH(patch({ recipientGets: "convert_usdc" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recipientGets: "convert_usdc" });
    expect(await recipientGetsDefault("u1")).toBe("convert_usdc");
    expect(await (await GET()).json()).toEqual({ currency: "USD", recipientGets: "convert_usdc" });
    const both = await PATCH(patch({ currency: "EUR", recipientGets: "send_as_is" }));
    expect(await both.json()).toEqual({ currency: "EUR", recipientGets: "send_as_is" });
  });

  it("rejects an unknown recipient-gets value and an empty body", async () => {
    for (const body of [{ recipientGets: "swap" }, { recipientGets: "" }, { recipientGets: 1 }, {}]) {
      expect((await PATCH(patch(body))).status).toBe(400);
    }
    expect(state.recipientSets).toEqual([]);
  });

  it("works with the migration not applied: reads default to convert to USDC, saving says unavailable", async () => {
    state.recipientGets = null;
    expect(await recipientGetsDefault("u1")).toBe("convert_usdc");
    expect(await (await GET()).json()).toEqual({ currency: "USD", recipientGets: "convert_usdc" });
    expect(await preferenceStore().recipientGetsAvailable("u1")).toBe(false);
    const res = await PATCH(patch({ recipientGets: "convert_usdc" }));
    expect(res.status).toBe(503);
    // The currency preference is unaffected.
    expect((await PATCH(patch({ currency: "NGN" }))).status).toBe(200);
  });

  it("falls back to send as is when the stored value is unrecognised", async () => {
    state.recipientGets = "weird";
    expect(await recipientGetsDefault("u1")).toBe("send_as_is");
  });

  it("falls back to USD when the stored value is unrecognised", async () => {
    state.stored = "XXX";
    expect(await preferredCurrency("u1")).toBe("USD");
  });
});
