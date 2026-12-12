import { transferFeeFor } from "../market/eligibility";
import { SCALE_DIGITS, type Decimal } from "../market/decimal";
import type { OrderResponse } from "../jupiter/types";

/**
 * Automatic input calculation for an invoice payment.
 *
 * Jupiter Swap API V2 `/order` is ExactIn only: `amount` is the INPUT amount and the response reports the
 * expected output. Jupiter cannot be asked for "at least X USDC out", so the input is found by a bounded
 * search: estimate from a fresh CoinGecko price, quote, compare the expected output with the minimum
 * acceptable settlement, and when it falls short scale the input by the real shortfall ratio and quote again.
 * The search never makes more than MAX_QUOTES `/order` calls and a result is only ever "ok" when the order's
 * expected output (net of a Token-2022 transfer fee) already meets the minimum. It is a quote time check:
 * Jupiter does not guarantee the executed output.
 */
export const MAX_QUOTES = 4;
/** Shared wall clock budget for all quotes of one request (the Jupiter client serialises and spaces /order calls). */
export const QUOTE_BUDGET_MS = 25_000;

const ONE = 10n ** BigInt(SCALE_DIGITS);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export interface QuoteStep {
  inputAmountBaseUnits: string;
  expectedUsdcBaseUnits: string;
  netExpectedUsdcBaseUnits: string;
  worstCaseUsdcBaseUnits: string;
}

export interface CalcInput {
  /** Minimum acceptable USDC settlement (base units), from the invoice. */
  minimumUsdcBaseUnits: bigint;
  /** Fresh CoinGecko USD price of the input token (scaled by 1e18). Initial estimate only. */
  priceUsd: Decimal | null;
  inputDecimals: number;
  /** Payer spendable balance. Null when it is not known (never in production). */
  spendableBaseUnits: bigint | null;
  transferFee?: { bps: number; maximumFee: bigint } | null;
  /** Validated ExactIn quote for an input amount. May throw (Jupiter, order validation). */
  quote: (inputAmountBaseUnits: bigint) => Promise<OrderResponse>;
  maxQuotes?: number;
  budgetMs?: number;
  now?: () => number;
}

export type CalcResult =
  | { status: "ok"; order: OrderResponse; inputAmountBaseUnits: bigint; netExpectedUsdcBaseUnits: bigint; worstCaseUsdcBaseUnits: bigint; estimateInputBaseUnits: bigint; steps: QuoteStep[] }
  | { status: "no_price" }
  /** The input needed exceeds what the wallet can spend. `requiredInputBaseUnits` is an estimate or the scaled input. */
  | { status: "insufficient_balance"; requiredInputBaseUnits: bigint; spendableBaseUnits: bigint; steps: QuoteStep[] }
  /** The quote cap or the time budget ran out before an order met the minimum. No order is returned. */
  | { status: "not_met"; reason: "attempts_exhausted" | "budget_exhausted" | "no_output" | "no_worst_case"; steps: QuoteStep[] };

/** Expected USDC after a Token-2022 transfer fee withheld from the amount sent (same rule as evaluateEligibility). */
export function netExpectedUsdc(out: bigint, input: bigint, fee: CalcInput["transferFee"]): bigint {
  if (!fee || input <= 0n) return out;
  return (out * (input - transferFeeFor(input, fee))) / input;
}

/**
 * Lowest USDC the swap can deliver within its own slippage limit, before any transfer fee. Null when the order reports
 * neither a minimum after slippage nor a slippage limit.
 */
export function worstCaseOutput(order: Pick<OrderResponse, "outAmount" | "otherAmountThreshold" | "slippageBps">): bigint | null {
  const out = BigInt(order.outAmount);
  const candidates: bigint[] = [];
  if (order.otherAmountThreshold !== undefined) candidates.push(BigInt(order.otherAmountThreshold));
  if (order.slippageBps !== undefined && Number.isFinite(order.slippageBps) && order.slippageBps >= 0 && order.slippageBps <= 10_000) {
    // Round the allowed loss UP so the worst case is never overstated.
    candidates.push(out - ceilDiv(out * BigInt(Math.ceil(order.slippageBps)), 10_000n));
  }
  if (candidates.length === 0) return null;
  const worst = candidates.reduce((a, b) => (b < a ? b : a));
  return worst < 0n ? 0n : worst;
}

/** Input base units worth `usdcBaseUnits` at `priceUsd`, rounded UP, no buffer. */
export function estimateInput(usdcBaseUnits: bigint, priceUsd: Decimal, inputDecimals: number): bigint {
  const base = ceilDiv(usdcBaseUnits * 10n ** BigInt(inputDecimals) * ONE, 10n ** 6n * priceUsd);
  return base < 1n ? 1n : base;
}

export async function calculateInvoiceInput(input: CalcInput): Promise<CalcResult> {
  const max = Math.max(1, Math.min(input.maxQuotes ?? MAX_QUOTES, MAX_QUOTES));
  const now = input.now ?? (() => Date.now());
  const deadline = now() + (input.budgetMs ?? QUOTE_BUDGET_MS);
  const min = input.minimumUsdcBaseUnits;
  if (input.priceUsd === null || input.priceUsd <= 0n) return { status: "no_price" };

  const estimate = estimateInput(min, input.priceUsd, input.inputDecimals);
  const steps: QuoteStep[] = [];
  const spendable = input.spendableBaseUnits;
  if (spendable !== null && estimate > spendable) {
    return { status: "insufficient_balance", requiredInputBaseUnits: estimate, spendableBaseUnits: spendable, steps };
  }

  let amount = estimate;
  for (let i = 0; i < max; i++) {
    if (i > 0 && now() >= deadline) return { status: "not_met", reason: "budget_exhausted", steps };
    const order = await input.quote(amount);
    const out = BigInt(order.outAmount);
    const net = netExpectedUsdc(out, amount, input.transferFee);
    if (out <= 0n) {
      steps.push({ inputAmountBaseUnits: amount.toString(), expectedUsdcBaseUnits: "0", netExpectedUsdcBaseUnits: "0", worstCaseUsdcBaseUnits: "0" });
      return { status: "not_met", reason: "no_output", steps };
    }
    const rawWorst = worstCaseOutput(order);
    if (rawWorst === null) {
      steps.push({ inputAmountBaseUnits: amount.toString(), expectedUsdcBaseUnits: out.toString(), netExpectedUsdcBaseUnits: net.toString(), worstCaseUsdcBaseUnits: "0" });
      return { status: "not_met", reason: "no_worst_case", steps };
    }
    const worst = netExpectedUsdc(rawWorst, amount, input.transferFee);
    steps.push({
      inputAmountBaseUnits: amount.toString(),
      expectedUsdcBaseUnits: out.toString(),
      netExpectedUsdcBaseUnits: net.toString(),
      worstCaseUsdcBaseUnits: worst.toString(),
    });
    if (worst >= min) {
      return { status: "ok", order, inputAmountBaseUnits: amount, netExpectedUsdcBaseUnits: net, worstCaseUsdcBaseUnits: worst, estimateInputBaseUnits: estimate, steps };
    }
    if (worst <= 0n) return { status: "not_met", reason: "no_output", steps };
    if (i === max - 1) break;
    // Scale by the measured shortfall of the WORST case (min / worst), rounded up, and always move by at least one base unit.
    let next = ceilDiv(amount * min, worst);
    if (next <= amount) next = amount + 1n;
    if (spendable !== null && next > spendable) {
      return { status: "insufficient_balance", requiredInputBaseUnits: next, spendableBaseUnits: spendable, steps };
    }
    amount = next;
  }
  return { status: "not_met", reason: "attempts_exhausted", steps };
}
