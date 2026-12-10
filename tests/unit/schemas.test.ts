import { describe, expect, it } from "vitest";
import { challengeRequestSchema, profileRequestSchema, verifyRequestSchema } from "@/lib/validation/schemas";

const addr = "11111111111111111111111111111111";

describe("request schemas", () => {
  it("accepts supported purposes only", () => {
    expect(challengeRequestSchema.safeParse({ walletAddress: addr, purpose: "login" }).success).toBe(true);
    expect(challengeRequestSchema.safeParse({ walletAddress: addr, purpose: "admin" }).success).toBe(false);
    expect(challengeRequestSchema.safeParse({ walletAddress: "0OIl", purpose: "login" }).success).toBe(false);
  });
  it("requires a uuid challenge id and a long signature", () => {
    expect(verifyRequestSchema.safeParse({ walletAddress: addr, challengeId: "x", nonce: "n".repeat(32), signature: "s".repeat(88) }).success).toBe(false);
  });
  it("requires a business name for merchants and ignores nothing client side about wallets", () => {
    expect(profileRequestSchema.safeParse({ accountType: "merchant", username: "shop_one" }).success).toBe(false);
    expect(profileRequestSchema.safeParse({ accountType: "merchant", username: "shop_one", businessName: "Shop" }).success).toBe(true);
    expect(profileRequestSchema.safeParse({ accountType: "personal", username: "ab" }).success).toBe(false);
  });
});
