import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const state = { spendable: 0n, marketCalls: 0, routeCalls: 0 };
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example" }) }));
vi.mock("@/server/services/session", () => ({ currentUser: async () => ({ id: "u1" }) }));
vi.mock("@/server/services/onboarding", () => ({ onboardingState: async () => ({ stage: "complete", walletAddress: "W" }) }));
vi.mock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => ({ hit: async () => true }) }));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => ({}) }));
vi.mock("@/server/payments", () => ({ jupiterClient: () => ({}), usdcMint: () => USDC }));
vi.mock("@/lib/jupiter/route", () => ({ checkRoute: async () => { state.routeCalls++; return {}; } }));
vi.mock("@/server/market/http", () => ({ marketFailure: () => new Response("fail", { status: 502 }) }));
vi.mock("@/server/market", () => ({
  portfolioService: () => ({ balanceOf: async () => ({ spendable: state.spendable, frozen: 0n }) }),
  marketService: () => ({ checkEligibility: async () => { state.marketCalls++; throw new Error("must not be called for USDC"); } }),
}));

import { POST } from "@/app/api/tokens/eligibility/route";

const call = (amount: string) =>
  POST(new Request("https://app.example/api/tokens/eligibility", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.example" }, body: JSON.stringify({ mint: USDC, amountBaseUnits: amount }) }));

describe("eligibility route, USDC branch", () => {
  beforeEach(() => {
    state.marketCalls = 0;
    state.routeCalls = 0;
  });

  it("is eligible on balance alone, without market or route checks", async () => {
    state.spendable = 5_000_000n;
    const res = await call("5000000");
    expect(await res.json()).toMatchObject({ mint: USDC, status: "eligible", reasons: [], notionalUsd: null, marketFetchedAt: null });
    expect(state.marketCalls).toBe(0);
    expect(state.routeCalls).toBe(0);
  });

  it("is rejected with INSUFFICIENT_BALANCE when the balance is short", async () => {
    state.spendable = 4_999_999n;
    const body = await (await call("5000000")).json();
    expect(body.status).toBe("rejected");
    expect(body.reasons[0].code).toBe("INSUFFICIENT_BALANCE");
    expect(state.marketCalls).toBe(0);
  });
});
