import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));

const results: Record<string, unknown> = {};
const started: string[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            started.push(table);
            return { data: results[table] ?? null };
          },
        }),
      }),
    }),
  }),
}));

import { onboardingState } from "@/server/services/onboarding";

const verified = { id: "u1", email_confirmed_at: "2024-01-01" } as unknown as User;

describe("onboardingState", () => {
  beforeEach(() => {
    started.length = 0;
    for (const k of Object.keys(results)) delete results[k];
  });

  it("does not query for an unverified email", async () => {
    expect(await onboardingState({ id: "u1" } as unknown as User)).toEqual({ stage: "verify_email" });
    expect(started).toEqual([]);
  });

  it("starts both queries before either result is used", async () => {
    await onboardingState(verified);
    expect(started).toEqual(["profiles", "wallets"]);
  });

  it("returns profile when there is no profile", async () => {
    results.wallets = { address: "A" };
    expect(await onboardingState(verified)).toEqual({ stage: "profile" });
  });

  it("returns wallet when there is a profile but no wallet", async () => {
    results.profiles = { username: "ann", account_type: "personal" };
    expect(await onboardingState(verified)).toEqual({ stage: "wallet", username: "ann", accountType: "personal" });
  });

  it("returns complete with both", async () => {
    results.profiles = { username: "ann", account_type: "merchant" };
    results.wallets = { address: "A" };
    expect(await onboardingState(verified)).toEqual({ stage: "complete", username: "ann", accountType: "merchant", walletAddress: "A" });
  });
});
