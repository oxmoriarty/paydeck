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

  it("limits per IP and per invoice", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 10; i++) expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r1", ipHash: "ip1" })).allowed).toBe(true);
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r1", ipHash: "ip1" })).allowed).toBe(false);
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r1", ipHash: "ip2" })).allowed).toBe(true);
    const tight = { perCaller: 10, perInvoice: 2 };
    await checkPublicOrderLimits(s, tight, { invoiceReference: "r3", ipHash: "a" });
    await checkPublicOrderLimits(s, tight, { invoiceReference: "r3", ipHash: "b" });
    expect((await checkPublicOrderLimits(s, tight, { invoiceReference: "r3", ipHash: "c" })).allowed).toBe(false);
  });

  it("a caller over its own limit does not charge the invoice bucket", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 500; i++) await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: "abuser" });
    // 10 allowed requests were charged to the invoice, the other 490 were not: other payers still pass.
    for (let i = 0; i < 100; i++) expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: `payer${i}` })).allowed).toBe(true);
  });

  it("has no wallet keyed bucket, so a third party cannot lock a payer out by naming their wallet", async () => {
    const s = new MemoryAdminLimitStore();
    // The attacker can only spend their own IP bucket. The victim, from another IP, is unaffected.
    for (let i = 0; i < 50; i++) await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: `attacker${i % 3}` });
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: "victim" })).allowed).toBe(true);
  });

  it("skips the IP bucket when no trusted IP is known; only the invoice backstop applies", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 30; i++) expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: null })).allowed).toBe(true);
    expect((await checkRejectedFlood(s, null)).allowed).toBe(true);
  });

  it("the rejected-request flood bucket does not touch payer buckets", async () => {
    const s = new MemoryAdminLimitStore();
    for (let i = 0; i < 70; i++) await checkRejectedFlood(s, "ipx");
    expect((await checkRejectedFlood(s, "ipx")).allowed).toBe(false);
    expect((await checkPublicOrderLimits(s, L, { invoiceReference: "r", ipHash: "ipx" })).allowed).toBe(true);
  });
});
