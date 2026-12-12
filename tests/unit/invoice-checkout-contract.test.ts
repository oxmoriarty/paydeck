import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { orderRequestSchema } from "@/lib/payments/schemas";
import { invoiceReviewRows } from "@/lib/payments/invoice-review";
import type { QuoteBreakdown } from "@/lib/payments/quote";

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Jupiter usage", () => {
  it("only ExactIn /order and /execute are used: no ExactOut, no other Swap V2 endpoint", () => {
    const src = files(join(process.cwd(), "src")).map((f) => readFileSync(f, "utf8")).join("\n");
    expect(src).not.toMatch(/ExactOut/);
    expect(src).not.toMatch(/\/build\b|swapMode=|slippageBps=/);
    const client = read("src/lib/jupiter/client.ts");
    expect(client).toContain("/order?");
    expect(client).toContain("/execute");
    expect(client).not.toMatch(/slippageBps|swapMode/);
  });
});

describe("order request schema", () => {
  const ref = "inv_" + "a".repeat(24);
  const rcp = `rcp_${"a".repeat(30)}.${"b".repeat(43)}`;
  const mint = "So11111111111111111111111111111111111111112";
  const base = { inputMint: mint, idempotencyKey: "abcdefgh12" };
  it("an invoice order needs no amount, and a tampered amount is accepted only to be ignored", () => {
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: ref }).success).toBe(true);
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: ref, inputAmountBaseUnits: "1" }).success).toBe(true);
  });
  it("a username payment still requires the amount", () => {
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: rcp }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: rcp, inputAmountBaseUnits: "100" }).success).toBe(true);
  });
  it("still refuses unknown fields such as a client tolerance or minimum", () => {
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: ref, toleranceBps: 500 }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: ref, minimumUsdcBaseUnits: "1" }).success).toBe(false);
  });
});

describe("checkout UI contract (no DOM test environment, so source level checks)", () => {
  const checkout = read("src/features/payments/checkout.tsx");
  it("an invoice checkout sends no amount and shows a fixed read only amount", () => {
    expect(checkout).toContain("const invoiceMode = config.minimumUsdcBaseUnits !== undefined");
    expect(checkout).toContain("fixedAmount={invoiceMode ?");
    expect(checkout).toMatch(/invoiceMode \? null : need/);
  });
  it("normal Pay has one Amount box in the saved currency and passes no invoice minimum", () => {
    const pay = read("src/features/payments/pay-form.tsx");
    expect(pay).toContain("fiatEntry: true");
    expect(pay).not.toContain("minimumUsdcBaseUnits");
    expect(checkout).toContain("<AmountBox");
    expect(read("src/features/payments/amount-box.tsx")).toContain('id="amount-input"');
  });
  it("the account invoice checkout passes the minimum so the payer only picks a token", () => {
    expect(read("src/features/payments/invoice-checkout.tsx")).toContain("minimumUsdcBaseUnits,");
  });
  it("the guest checkout never reaches Jupiter or the order endpoint that calculates swaps", () => {
    const guest = read("src/features/payments/guest-invoice-checkout.tsx");
    expect(guest).not.toMatch(/jupiter/i);
    expect(guest).not.toContain("/api/payments/order");
  });
});

describe("review rows", () => {
  const q = {
    estimate: true,
    router: "metis",
    inputMint: "MintIn",
    inputAmountBaseUnits: "99500000",
    expectedOutputUsdcBaseUnits: "4980000",
    minimumOutputUsdcBaseUnits: "4900000",
    slippageBps: null,
    priceImpactPct: null,
    fee: { totalBps: 5, mint: "FeeMint", platformBps: 2, platformAmountBaseUnits: "20000", note: "" },
    network: { signatureFeeLamports: 5000, prioritizationFeeLamports: 1000, paidBySender: true },
    ata: { recipientUsdcAccountExists: true, rentLamports: "0", jupiterEstimateLamports: null, senderPays: false },
    totalSenderCost: { inputMint: "MintIn", inputAmountBaseUnits: "99500000", solLamports: "6000" },
    invoice: { targetUsdcBaseUnits: "5000000", minimumUsdcBaseUnits: "4975000", netExpectedUsdcBaseUnits: "4980000", worstCaseUsdcBaseUnits: "4900000", spendableBaseUnits: null, inputDecimals: 9, estimateInputBaseUnits: "99500000", quotesUsed: 1 },
  } satisfies QuoteBreakdown;
  it("keeps swap fee, platform fee and fee mint apart, and labels unknowns honestly", () => {
    const rows = Object.fromEntries(invoiceReviewRows(q, { inputSymbol: null, usdcMint: null })!.map((r) => [r.key, r.value]));
    expect(rows.swap_fee).toBe("0.05%");
    expect(rows.platform_fee).toBe("0.02%, 20000 base units");
    expect(rows.fee_mint).toBe("FeeMint");
    expect(rows.available_balance).toBe("Unknown");
    expect(rows.price_impact).toBe("Unknown");
    expect(rows.slippage).toBe("Set automatically by Jupiter");
    expect(rows.ata_rent).toBe("Not needed (account exists)");
    expect(rows.input_token).toBe("MintIn");
  });
  it("is null for a payment that is not an invoice", () => {
    expect(invoiceReviewRows({ ...q, invoice: undefined }, { inputSymbol: "SOL", usdcMint: null })).toBeNull();
  });
});
