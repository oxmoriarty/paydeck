import type { OrderResponse } from "../jupiter/types";

export interface QuoteBreakdown {
  /** Always true. Every figure is an estimate until the transaction is finalized. */
  estimate: true;
  router: string;
  inputMint: string;
  inputAmountBaseUnits: string;
  expectedOutputUsdcBaseUnits: string;
  minimumOutputUsdcBaseUnits: string | null;
  slippageBps: number | null;
  /** Absolute percent, decimal string. Distinct from slippage and from market price deviation. */
  priceImpactPct: string | null;
  fee: {
    totalBps: number | null;
    mint: string | null;
    platformBps: number | null;
    platformAmountBaseUnits: string | null;
    /** The fee may be denominated in a mint other than the input token. */
    note: string;
  };
  network: {
    signatureFeeLamports: number;
    prioritizationFeeLamports: number;
    paidBySender: boolean;
  };
  ata: {
    recipientUsdcAccountExists: boolean;
    /** From the RPC `getMinimumBalanceForRentExemption`. Never hardcoded. */
    rentLamports: string;
    jupiterEstimateLamports: number | null;
    senderPays: boolean;
  };
  totalSenderCost: { inputMint: string; inputAmountBaseUnits: string; solLamports: string };
  /**
   * Present for a Send as is payment: the recipient gets exactly this token (not USDC). `receivedBaseUnits` is what must reach the
   * recipient (net of any token fee), and is what verification checks on chain.
   */
  sendAsIs?: { mint: string; symbol: string | null; decimals: number; native: boolean; hasTransferFee: boolean; receivedBaseUnits: string };
  /** True for a direct USDC transfer: no swap provider, no route, slippage or price impact. */
  direct?: true;
  /** Direct USDC only: the payer's SOL against what the transaction needs (network fee, account rent, safety margin). */
  solCheck?: { payerLamports: string; requiredLamports: string; safetyMarginLamports: string };
  /**
   * Token-2022 transfer fee, charged by the token itself (not by Paydeck, Jupiter or the network). Present only when the
   * input token has a fee. `amountBaseUnits` is withheld from `inputAmountBaseUnits` as it moves; the payer sends the fee on top of
   * the amount that is meant to reach the swap.
   */
  tokenTransferFee?: { amountBaseUnits: string; bps: number; maximumFeeBaseUnits: string; intendedNetBaseUnits: string };
  /**
   * Present for invoice payments. Written by the server when the input was calculated, and used again to
   * revalidate the order before /execute. Base unit strings, never rounded.
   */
  invoice?: InvoiceQuote;
}

export interface InvoiceQuote {
  /** Authoritative nominal USDC amount of the invoice. */
  targetUsdcBaseUnits: string;
  /** Minimum acceptable USDC settlement (target with the server tolerance, rounded up). */
  minimumUsdcBaseUnits: string;
  /** Expected USDC from the order, net of a Token-2022 transfer fee. Must be >= minimum for the order to exist. */
  netExpectedUsdcBaseUnits: string;
  /**
   * Worst case USDC within the swap's own slippage limit (net of a transfer fee). The order is only created when this is
   * >= the minimum, so a result at the slippage limit still settles the invoice. Re-checked before /execute.
   */
  worstCaseUsdcBaseUnits: string;
  /** Spendable balance of the input token at order time. Null when unknown. */
  spendableBaseUnits: string | null;
  inputDecimals: number;
  /** Initial CoinGecko based estimate of the input amount. Not authoritative. */
  estimateInputBaseUnits: string;
  /** Number of Jupiter /order quotes it took. */
  quotesUsed: number;
}

export interface QuoteContext {
  taker: string;
  ataExists: boolean;
  rentExemptLamports: bigint;
}

function paidBySender(payer: string | null | undefined, taker: string): boolean {
  // Unknown payer is treated as the sender so the estimate never understates the cost.
  return payer === null || payer === undefined || payer === taker;
}

export function buildQuote(order: OrderResponse, ctx: QuoteContext): QuoteBreakdown {
  const sigLamports = order.signatureFeeLamports ?? 0;
  const prioLamports = order.prioritizationFeeLamports ?? 0;
  const networkSender = paidBySender(order.signatureFeePayer, ctx.taker);
  const prioSender = paidBySender(order.prioritizationFeePayer, ctx.taker);
  const rentSender = paidBySender(order.rentFeePayer, ctx.taker);

  let rent = 0n;
  if (!ctx.ataExists) rent = ctx.rentExemptLamports;
  if (order.rentFeeLamports && BigInt(order.rentFeeLamports) > rent) rent = BigInt(order.rentFeeLamports);

  const sol =
    (networkSender ? BigInt(sigLamports) : 0n) + (prioSender ? BigInt(prioLamports) : 0n) + (rentSender ? rent : 0n);

  const impact = order.priceImpact === undefined ? null : Math.abs(order.priceImpact).toFixed(6);
  return {
    estimate: true,
    router: order.router,
    inputMint: order.inputMint,
    inputAmountBaseUnits: order.inAmount,
    expectedOutputUsdcBaseUnits: order.outAmount,
    minimumOutputUsdcBaseUnits: order.otherAmountThreshold ?? null,
    slippageBps: order.slippageBps ?? null,
    priceImpactPct: impact,
    fee: {
      totalBps: order.feeBps ?? null,
      mint: order.feeMint ?? order.platformFee?.feeMint ?? null,
      platformBps: order.platformFee?.feeBps ?? null,
      platformAmountBaseUnits: order.platformFee?.amount ?? null,
      note:
        order.feeMint && order.feeMint !== order.inputMint
          ? "The swap fee is collected in a different token than the one you pay with."
          : "The swap fee is included in the quote.",
    },
    network: { signatureFeeLamports: sigLamports, prioritizationFeeLamports: prioLamports, paidBySender: networkSender && prioSender },
    ata: {
      recipientUsdcAccountExists: ctx.ataExists,
      rentLamports: rent.toString(),
      jupiterEstimateLamports: order.rentFeeLamports ?? null,
      senderPays: rentSender,
    },
    totalSenderCost: { inputMint: order.inputMint, inputAmountBaseUnits: order.inAmount, solLamports: sol.toString() },
  };
}
