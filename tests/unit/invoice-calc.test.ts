import { describe, expect, it, vi } from "vitest";
import { calculateInvoiceInput, estimateInput, MAX_QUOTES, netExpectedUsdc, worstCaseOutput, type CalcInput } from "@/lib/payments/invoice-calc";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { OrderResponse } from "@/lib/jupiter/types";
import { JupiterError } from "@/lib/jupiter/client";

const order = (inAmount: bigint, out: bigint, slippageBps = 0): OrderResponse =>
  ({ inputMint: "in", outputMint: "usdc", inAmount: inAmount.toString(), outAmount: out.toString(), slippageBps, router: "metis", requestId: "r", transaction: "tx" }) as OrderResponse;

/** A market where the input token is worth `price` USDC with 9 decimals and a `slip` bps shortfall versus the CoinGecko price. */
const market = (price: bigint, slipBps = 0n) => (amount: bigint) => (amount * price * (10_000n - slipBps)) / 10_000n / 1000n; // 9 dec -> 6 dec

const base = (over: Partial<CalcInput> = {}): CalcInput => ({
  minimumUsdcBaseUnits: 5_000_000n,
  priceUsd: decimal(50),
  inputDecimals: 9,
  spendableBaseUnits: 10n ** 12n,
  quote: async () => order(0n, 0n),
  ...over,
});

describe("estimateInput", () => {
  it("rounds up and uses integer math", () => {
    expect(estimateInput(5_000_000n, decimal(50), 9)).toBe(100_000_000n);
    expect(estimateInput(5_000_001n, decimal(50), 9)).toBe(100_000_020n);
    expect(estimateInput(1n, decimal(1_000_000), 9)).toBe(1n);
  });
  it("handles tiny and huge amounts", () => {
    expect(estimateInput(1n, parseDecimal("0.000001")!, 6)).toBe(1_000_000n);
    expect(estimateInput(10n ** 15n, decimal(1), 6)).toBe(10n ** 15n);
  });
});

describe("calculateInvoiceInput", () => {
  it("stops at the first quote when it is sufficient", async () => {
    const quote = vi.fn(async (a: bigint) => order(a, market(50n)(a)));
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r).toMatchObject({ status: "ok", inputAmountBaseUnits: 100_000_000n });
    expect(quote).toHaveBeenCalledTimes(1);
  });

  it("requotes from the real shortfall ratio, not a fixed percentage, and stops once sufficient", async () => {
    // CoinGecko says 50, the route delivers 1% less.
    const m = market(50n, 100n);
    const quote = vi.fn(async (a: bigint) => order(a, m(a)));
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(quote.mock.calls.length).toBe(2);
    expect(quote.mock.calls[0][0]).toBe(100_000_000n);
    // second input = ceil(first * minimum / output), which is about +1.0101%, not a hardcoded buffer.
    const firstOut = m(100_000_000n);
    expect(quote.mock.calls[1][0]).toBe((100_000_000n * 5_000_000n + firstOut - 1n) / firstOut);
    expect(BigInt(r.order.outAmount)).toBeGreaterThanOrEqual(5_000_000n);
  });

  it("never exceeds the quote cap even when the route can never deliver the minimum", async () => {
    const quote = vi.fn(async (a: bigint) => order(a, 4_999_999n));
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r).toMatchObject({ status: "not_met", reason: "attempts_exhausted" });
    expect(quote).toHaveBeenCalledTimes(MAX_QUOTES);
  });

  it("cannot be asked for more quotes than the hard cap", async () => {
    const quote = vi.fn(async (a: bigint) => order(a, 1n));
    await calculateInvoiceInput(base({ quote, maxQuotes: 50 }));
    expect(quote.mock.calls.length).toBeLessThanOrEqual(MAX_QUOTES);
  });

  it("succeeds on the last allowed attempt", async () => {
    // Output grows slower than the input (price impact), so the proportional step undershoots until the last quote.
    let call = 0;
    const quote = vi.fn(async (a: bigint) => {
      call += 1;
      return order(a, call < MAX_QUOTES ? 4_000_000n + BigInt(call) * 100_000n : 5_000_000n);
    });
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r.status).toBe("ok");
    expect(quote).toHaveBeenCalledTimes(MAX_QUOTES);
  });

  it("accepts exactly the minimum and rejects one base unit below it", async () => {
    expect((await calculateInvoiceInput(base({ quote: async (a) => order(a, 5_000_000n) }))).status).toBe("ok");
    const below = vi.fn(async (a: bigint) => order(a, 4_999_999n));
    expect((await calculateInvoiceInput(base({ quote: below }))).status).toBe("not_met");
  });

  it("always increases the input by at least one base unit", async () => {
    const amounts: bigint[] = [];
    await calculateInvoiceInput(
      base({
        priceUsd: decimal(5_000_000),
        quote: async (a) => {
          amounts.push(a);
          return order(a, 4_999_999n);
        },
      }),
    );
    expect(amounts.length).toBe(MAX_QUOTES);
    for (let i = 1; i < amounts.length; i++) expect(amounts[i]).toBeGreaterThan(amounts[i - 1]);
  });

  it("stops without calling Jupiter when the estimate already exceeds the spendable balance", async () => {
    const quote = vi.fn();
    const r = await calculateInvoiceInput(base({ quote, spendableBaseUnits: 99_999_999n }));
    expect(r).toMatchObject({ status: "insufficient_balance", requiredInputBaseUnits: 100_000_000n, spendableBaseUnits: 99_999_999n });
    expect(quote).not.toHaveBeenCalled();
  });

  it("stops when the scaled input exceeds the spendable balance", async () => {
    const m = market(50n, 500n);
    const quote = vi.fn(async (a: bigint) => order(a, m(a)));
    const r = await calculateInvoiceInput(base({ quote, spendableBaseUnits: 100_000_000n }));
    expect(r.status).toBe("insufficient_balance");
    expect(quote).toHaveBeenCalledTimes(1);
  });

  it("reports no price and never quotes", async () => {
    const quote = vi.fn();
    expect(await calculateInvoiceInput(base({ quote, priceUsd: null }))).toEqual({ status: "no_price" });
    expect(await calculateInvoiceInput(base({ quote, priceUsd: 0n }))).toEqual({ status: "no_price" });
    expect(quote).not.toHaveBeenCalled();
  });

  it("stops when the time budget is spent", async () => {
    let t = 0;
    const quote = vi.fn(async (a: bigint) => {
      t += 10_000;
      return order(a, 4_000_000n);
    });
    const r = await calculateInvoiceInput(base({ quote, now: () => t, budgetMs: 15_000 }));
    expect(r).toMatchObject({ status: "not_met", reason: "budget_exhausted" });
    expect(quote).toHaveBeenCalledTimes(2);
  });

  it("stops on a zero output (no usable route)", async () => {
    const quote = vi.fn(async (a: bigint) => order(a, 0n));
    expect(await calculateInvoiceInput(base({ quote }))).toMatchObject({ status: "not_met", reason: "no_output" });
    expect(quote).toHaveBeenCalledTimes(1);
  });

  it("propagates quote failures (rate limit, no route) without further quotes", async () => {
    const quote = vi.fn(async () => {
      throw new JupiterError("rate_limited", 429);
    });
    await expect(calculateInvoiceInput(base({ quote }))).rejects.toMatchObject({ code: "rate_limited" });
    expect(quote).toHaveBeenCalledTimes(1);
  });

  it("judges a Token-2022 transfer fee token on the net output", async () => {
    const fee = { bps: 100, maximumFee: 10n ** 18n };
    expect(netExpectedUsdc(1_000_000n, 100n, fee)).toBe(990_000n);
    const quote = vi.fn(async (a: bigint) => order(a, market(50n)(a)));
    const r = await calculateInvoiceInput(base({ quote, transferFee: fee }));
    expect(r.status).toBe("ok");
    // The first quote is short by the fee; rounding of the withheld fee can need one more small step.
    expect(quote.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(quote.mock.calls.length).toBeLessThanOrEqual(3);
    if (r.status === "ok") expect(r.netExpectedUsdcBaseUnits).toBeGreaterThanOrEqual(5_000_000n);
  });

  it("never returns an order whose output is below the minimum as ok", async () => {
    for (const out of [0n, 1n, 4_999_999n]) {
      const r = await calculateInvoiceInput(base({ quote: async (a) => order(a, out) }));
      expect(r.status).not.toBe("ok");
      expect("order" in r).toBe(false);
    }
  });
});

describe("worst case sizing (underpayment protection)", () => {
  const withSlip = (inAmount: bigint, out: bigint, slippageBps?: number, otherAmountThreshold?: bigint): OrderResponse =>
    ({
      inputMint: "in",
      outputMint: "usdc",
      inAmount: inAmount.toString(),
      outAmount: out.toString(),
      ...(slippageBps === undefined ? {} : { slippageBps }),
      ...(otherAmountThreshold === undefined ? {} : { otherAmountThreshold: otherAmountThreshold.toString() }),
      router: "metis",
      requestId: "r",
      transaction: "tx",
    }) as OrderResponse;

  it("worstCaseOutput prefers the reported minimum and takes the lower of it and the slippage derived figure", () => {
    expect(worstCaseOutput(withSlip(1n, 1_000_000n, undefined, 990_000n))).toBe(990_000n);
    expect(worstCaseOutput(withSlip(1n, 1_000_000n, 100))).toBe(990_000n);
    expect(worstCaseOutput(withSlip(1n, 1_000_000n, 100, 995_000n))).toBe(990_000n);
    expect(worstCaseOutput(withSlip(1n, 1_000_000n, 100, 980_000n))).toBe(980_000n);
    // Rounds the allowed loss up: 1 bp of 10_001 is 1.0001, so the loss is 2.
    expect(worstCaseOutput(withSlip(1n, 10_001n, 1))).toBe(9_999n);
    expect(worstCaseOutput(withSlip(1n, 1_000_000n))).toBeNull();
  });

  it("with the buffer equal to the slippage limit, the worst case output is never below the minimum", async () => {
    for (const slip of [0, 1, 50, 100, 300, 1000]) {
      const m = market(50n, 30n);
      const quote = vi.fn(async (a: bigint) => withSlip(a, m(a), slip));
      const r = await calculateInvoiceInput(base({ quote }));
      expect(r.status, `slippage ${slip}`).toBe("ok");
      if (r.status !== "ok") return;
      const worst = worstCaseOutput(r.order) as bigint;
      expect(worst).toBeGreaterThanOrEqual(5_000_000n);
      expect(r.worstCaseUsdcBaseUnits).toBe(worst);
      // The expected output is above the minimum by about the slippage: the surplus goes to the merchant.
      expect(BigInt(r.order.outAmount)).toBeGreaterThanOrEqual(worst);
      expect(quote.mock.calls.length).toBeLessThanOrEqual(MAX_QUOTES);
    }
  });

  it("uses the reported otherAmountThreshold when the response has it", async () => {
    // Route at price 50, a threshold 2% below the output.
    const quote = vi.fn(async (a: bigint) => {
      const out = market(50n)(a);
      return withSlip(a, out, undefined, (out * 98n) / 100n);
    });
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(BigInt(r.order.otherAmountThreshold as string)).toBeGreaterThanOrEqual(5_000_000n);
    expect(r.inputAmountBaseUnits).toBeGreaterThan(100_000_000n);
  });

  it("requotes when the expected output meets the minimum but the worst case does not", async () => {
    const quote = vi.fn(async (a: bigint) => withSlip(a, market(50n)(a), 200));
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r.status).toBe("ok");
    expect(quote.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(BigInt(quote.mock.calls[0][0] as bigint)).toBe(100_000_000n);
  });

  it("fails closed when the order reports neither a minimum nor a slippage limit", async () => {
    const quote = vi.fn(async (a: bigint) => withSlip(a, market(50n)(a)));
    expect(await calculateInvoiceInput(base({ quote }))).toMatchObject({ status: "not_met", reason: "no_worst_case" });
    expect(quote).toHaveBeenCalledTimes(1);
  });

  it("keeps the bounded loop: gives up after the cap when the worst case can never reach the minimum", async () => {
    const quote = vi.fn(async (a: bigint) => withSlip(a, 5_100_000n, 500));
    const r = await calculateInvoiceInput(base({ quote }));
    expect(r).toMatchObject({ status: "not_met", reason: "attempts_exhausted" });
    expect(quote).toHaveBeenCalledTimes(MAX_QUOTES);
  });

  it("applies the transfer fee to the worst case as well", async () => {
    const fee = { bps: 100, maximumFee: 10n ** 12n };
    const quote = vi.fn(async (a: bigint) => withSlip(a, market(50n)(a), 100));
    const r = await calculateInvoiceInput(base({ quote, transferFee: fee }));
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    const worst = netExpectedUsdc(worstCaseOutput(r.order) as bigint, r.inputAmountBaseUnits, fee);
    expect(worst).toBeGreaterThanOrEqual(5_000_000n);
    expect(r.worstCaseUsdcBaseUnits).toBe(worst);
  });
});
