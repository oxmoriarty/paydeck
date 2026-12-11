import type { RouteCheck } from "../market/eligibility";
import { JupiterError, type JupiterClient } from "./client";

/**
 * Quote only route feasibility (no taker, so no transaction is built). Jupiter is used here only to
 * learn whether an executable route to USDC exists and what impact it reports. The executable
 * transaction is validated again when the payment order is created.
 */
export async function checkRoute(
  jupiter: Pick<JupiterClient, "getOrder">,
  params: { inputMint: string; outputMint: string; amountBaseUnits: bigint },
): Promise<RouteCheck> {
  let order;
  try {
    order = await jupiter.getOrder({ inputMint: params.inputMint, outputMint: params.outputMint, amount: params.amountBaseUnits.toString() });
  } catch (e) {
    // A 4xx other than 429 means Jupiter does not route this request (unsupported mint, no route).
    // Timeouts, 429 and 5xx stay errors so the caller fails closed as "unavailable", not "ineligible".
    if (e instanceof JupiterError && e.code === "http" && e.status !== undefined && e.status >= 400 && e.status < 500) {
      return { executable: false, priceImpactPct: null };
    }
    throw e;
  }
  const executable =
    order.inputMint === params.inputMint &&
    order.outputMint === params.outputMint &&
    order.inAmount === params.amountBaseUnits.toString() &&
    BigInt(order.outAmount) > 0n;
  return {
    executable,
    priceImpactPct: order.priceImpact === undefined ? null : Math.abs(order.priceImpact).toFixed(6),
    outAmountBaseUnits: order.outAmount,
  };
}
