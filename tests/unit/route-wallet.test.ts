import { describe, expect, it } from "vitest";
import { excludesJupiterzFor, parseOrderWallet } from "@/lib/payments/route-wallet";
import { orderWalletId } from "@/features/wallet/signing-context";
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

describe("orderWalletId (client)", () => {
  const w = (name: string) => ({ name });
  it("embedded wins", () => expect(orderWalletId({ embedded: true, injected: [w("Phantom")], rememberedId: null })).toBe("embedded"));
  it("one injected catalog wallet", () => expect(orderWalletId({ embedded: false, injected: [w("Phantom")], rememberedId: null })).toBe("phantom"));
  it("an unlisted injected wallet is left out", () => expect(orderWalletId({ embedded: false, injected: [w("Other")], rememberedId: null })).toBeUndefined());
  it("several injected wallets use the remembered one, else none", () => {
    expect(orderWalletId({ embedded: false, injected: [w("Phantom"), w("Solflare")], rememberedId: "solflare" })).toBe("solflare");
    expect(orderWalletId({ embedded: false, injected: [w("Phantom"), w("Solflare")], rememberedId: null })).toBeUndefined();
  });
  it("no injected wallet uses the remembered wallet (deeplink)", () => {
    expect(orderWalletId({ embedded: false, injected: [], rememberedId: "phantom" })).toBe("phantom");
    expect(orderWalletId({ embedded: false, injected: [], rememberedId: null })).toBeUndefined();
  });
});
