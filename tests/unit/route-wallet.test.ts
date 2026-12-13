import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { excludesJupiterzFor, parseOrderWallet, routingWalletFor } from "@/lib/payments/route-wallet";
import { orderRequestSchema } from "@/lib/payments/schemas";

const base = { inputMint: "So11111111111111111111111111111111111111112", recipientReference: `rcp_${"a".repeat(24)}.${"b".repeat(24)}`, inputAmountBaseUnits: "100", idempotencyKey: "idem-key-12345" };

describe("parseOrderWallet", () => {
  it("accepts catalog ids and embedded, ignores anything else", () => {
    for (const id of ["phantom", "solflare", "jupiter", "backpack", "trust", "embedded"]) expect(parseOrderWallet(id)).toBe(id);
    for (const v of ["Phantom", "phantom ", "", "x".repeat(500), 5, null, undefined, {}, ["phantom"]]) expect(parseOrderWallet(v)).toBeNull();
  });
  it("only Phantom excludes jupiterz", () => {
    expect(excludesJupiterzFor("phantom")).toBe(true);
    for (const id of ["solflare", "jupiter", "backpack", "trust", "embedded", null] as const) expect(excludesJupiterzFor(id)).toBe(false);
  });
});

describe("order request schema", () => {
  it("keeps a string wallet and drops an invalid type instead of failing the order", () => {
    expect(orderRequestSchema.parse({ ...base, signingWallet: "phantom" }).signingWallet).toBe("phantom");
    expect(orderRequestSchema.parse({ ...base, signingWallet: 7 }).signingWallet).toBeUndefined();
    expect(orderRequestSchema.parse({ ...base, signingWallet: "x".repeat(200) }).signingWallet).toBeUndefined();
    expect(orderRequestSchema.parse(base).signingWallet).toBeUndefined();
  });
});

describe("routingWalletFor (server fallback, D-49)", () => {
  it("a valid wallet from the client wins over the linked name", () => {
    expect(routingWalletFor("solflare", "Phantom")).toBe("solflare");
    expect(routingWalletFor("embedded", "Phantom")).toBe("embedded");
  });
  it("without a valid client wallet the linked wallet name is mapped to a catalog id", () => {
    expect(routingWalletFor(undefined, "Phantom")).toBe("phantom");
    expect(routingWalletFor("junk", "Solflare")).toBe("solflare");
    expect(routingWalletFor(null, "Backpack")).toBe("backpack");
  });
  it("an unknown, look-alike or missing linked name gives no hint (all routes)", () => {
    for (const n of ["phantom", "PHANTOM", "Phantom Wallet", "Paydeck wallet", "", null, undefined]) expect(routingWalletFor(undefined, n)).toBeNull();
  });
  it("only narrows: the hint can exclude jupiterz for Phantom and nothing else", () => {
    expect(excludesJupiterzFor(routingWalletFor(undefined, "Phantom"))).toBe(true);
    expect(excludesJupiterzFor(routingWalletFor(undefined, "Solflare"))).toBe(false);
    expect(excludesJupiterzFor(routingWalletFor(undefined, null))).toBe(false);
  });
  it("the order route applies it with the account's linked name and passes only the hint on", () => {
    const src = readFileSync("src/app/api/payments/order/route.ts", "utf8");
    expect(src).toContain("routingWalletFor(null, await verifiedWalletName(user.id))");
    expect(src).toContain("signingWallet: signingWallet ?? undefined");
  });
});
