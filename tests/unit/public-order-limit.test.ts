import { describe, expect, it } from "vitest";
import { MemoryAdminLimitStore } from "@/lib/security/admin-rate-limit";
import { checkPublicOrderLimits, checkRejectedFlood, publicOrderLimitsFromEnv } from "@/lib/security/public-order-limit";

const L = { perCaller: 10, perInvoice: 120 };

describe("public order limits", () => {
  it("defaults to 10 per caller and 120 per invoice, and invalid env falls back", () => {
    expect(publicOrderLimitsFromEnv({})).toEqual(L);
    expect(publicOrderLimitsFromEnv({ PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN: "5", PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN: "20" })).toEqual({ perCaller: 5, perInvoice: 20 });
    expect(publicOrderLimitsFromEnv({ PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN: "0", PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN: "x" })).toEqual(L);
  });

  it("limits per IP, per wallet and per invoice independently", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 10; i++) expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r1", ipHash: "ip1", payerWallet: `w${i}` })).allowed).toBe(true);
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r1", ipHash: "ip1", payerWallet: "w99" })).allowed).toBe(false);
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r1", ipHash: "ip2", payerWallet: "w99" })).allowed).toBe(true);
    for (let i = 0; i < 10; i++) await checkPublicOrderLimits(s, L, { invoiceReference: "r2", ipHash: "ip3", payerWallet: "wa" });
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r2", ipHash: "ip4", payerWallet: "wa" })).allowed).toBe(false);
    const tight = { perCaller: 10, perInvoice: 2 };
    await checkPublicOrderLimits(s, tight, { invoiceReference: "r3", ipHash: "a", payerWallet: "x1" });
    await checkPublicOrderLimits(s, tight, { invoiceReference: "r3", ipHash: "b", payerWallet: "x2" });
    expect((await checkPublicOrderLimits(s, tight, { invoiceReference: "r3", ipHash: "c", payerWallet: "x3" })).allowed).toBe(false);
  });

  it("skips the IP bucket when no trusted IP is known and the wallet bucket when none is sent", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 30; i++) expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: null, payerWallet: `w${i}` })).allowed).toBe(true);
    expect((await checkRejectedFlood(s, null)).allowed).toBe(true);
  });

  it("the rejected-request flood bucket does not touch payer buckets", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 70; i++) await checkRejectedFlood(s, "ipx");
    expect((await checkRejectedFlood(s, "ipx")).allowed).toBe(false);
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: "ipx", payerWallet: "w" })).allowed).toBe(true);
  });
});
