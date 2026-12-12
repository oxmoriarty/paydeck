import { fromBaseUnitsString } from "./amount";
import type { QuoteBreakdown } from "./quote";

export interface ReviewRow {
  key: string;
  label: string;
  value: string;
}

const USDC_DECIMALS = 6;

/**
 * Rows for the invoice payment review. Every component is its own row: nothing is merged into one fee
 * figure. Values come from the server's quote. Pure, so it is unit tested without a DOM.
 */
export function invoiceReviewRows(q: QuoteBreakdown, ctx: { inputSymbol: string | null; usdcMint: string | null }): ReviewRow[] | null {
  const inv = q.invoice;
  if (!inv) return null;
  const sym = ctx.inputSymbol ?? "tokens";
  const usdc = (v: string) => `${fromBaseUnitsString(v, USDC_DECIMALS, USDC_DECIMALS)} USDC`;
  const input = (v: string) => `${fromBaseUnitsString(v, inv.inputDecimals, inv.inputDecimals)} ${sym}`;
  const sol = (lamports: string | number) => `${fromBaseUnitsString(String(lamports), 9, 9)} SOL`;

  const feeMint = q.fee.mint;
  const feeAmount = (v: string) => {
    if (feeMint && feeMint === q.inputMint) return input(v);
    if (feeMint && ctx.usdcMint && feeMint === ctx.usdcMint) return usdc(v);
    return `${v} base units`;
  };
  const platform =
    q.fee.platformBps === null && q.fee.platformAmountBaseUnits === null
      ? "None reported"
      : [q.fee.platformBps === null ? null : `${q.fee.platformBps / 100}%`, q.fee.platformAmountBaseUnits === null ? null : feeAmount(q.fee.platformAmountBaseUnits)]
          .filter(Boolean)
          .join(", ");
  const sigAndPrio = q.network.signatureFeeLamports + q.network.prioritizationFeeLamports;
  const rent = q.ata.recipientUsdcAccountExists ? "Not needed (account exists)" : `${sol(q.ata.rentLamports)}${q.ata.senderPays ? " paid by you" : " (not paid by you)"}`;

  const tokenFee: ReviewRow[] = q.tokenTransferFee
    ? [
        { key: "token_transfer_fee", label: "Token transfer fee (charged by the token)", value: `${input(q.tokenTransferFee.amountBaseUnits)}, ${q.tokenTransferFee.bps / 100}%, cap ${input(q.tokenTransferFee.maximumFeeBaseUnits)}` },
        { key: "amount_after_token_fee", label: "Amount reaching the swap after the token fee", value: input(q.tokenTransferFee.intendedNetBaseUnits) },
      ]
    : [];

  if (q.direct) {
    // Direct USDC transfer: no swap, so no route, slippage, price impact or swap fee rows.
    return [
      { key: "invoice_amount", label: "Invoice amount", value: usdc(inv.targetUsdcBaseUnits) },
      { key: "minimum_usdc", label: "Minimum acceptable USDC", value: usdc(inv.minimumUsdcBaseUnits) },
      { key: "you_send", label: "You send (full invoice amount)", value: usdc(q.inputAmountBaseUnits) },
      { key: "network_fee", label: "Network fee", value: sol(q.network.signatureFeeLamports + q.network.prioritizationFeeLamports) },
      { key: "ata_rent", label: "Recipient USDC account rent", value: q.ata.recipientUsdcAccountExists ? "Not needed (account exists)" : `${sol(q.ata.rentLamports)} paid by you` },
      { key: "total_cost", label: "Total cost", value: `${usdc(q.totalSenderCost.inputAmountBaseUnits)} + ${sol(q.totalSenderCost.solLamports)}` },
    ];
  }

  return [
    { key: "invoice_amount", label: "Invoice amount", value: usdc(inv.targetUsdcBaseUnits) },
    { key: "minimum_usdc", label: "Minimum acceptable USDC", value: usdc(inv.minimumUsdcBaseUnits) },
    { key: "input_token", label: "Input token", value: ctx.inputSymbol ?? q.inputMint },
    { key: "available_balance", label: "Available balance", value: inv.spendableBaseUnits === null ? "Unknown" : input(inv.spendableBaseUnits) },
    { key: "calculated_input", label: "Calculated input", value: input(q.inputAmountBaseUnits) },
    ...tokenFee,
    { key: "expected_output", label: "Expected USDC output", value: usdc(inv.netExpectedUsdcBaseUnits) },
    { key: "min_after_slippage", label: "Minimum output after slippage", value: q.minimumOutputUsdcBaseUnits ? usdc(q.minimumOutputUsdcBaseUnits) : "Not provided" },
    { key: "worst_case", label: "Worst case USDC within slippage", value: usdc(inv.worstCaseUsdcBaseUnits) },
    { key: "price_impact", label: "Price impact", value: q.priceImpactPct === null ? "Unknown" : `${q.priceImpactPct}%` },
    { key: "swap_fee", label: "Swap fee (total)", value: q.fee.totalBps === null ? "Not provided" : `${q.fee.totalBps / 100}%` },
    { key: "platform_fee", label: "Platform fee", value: platform },
    { key: "fee_mint", label: "Fee token", value: feeMint ?? "Not provided" },
    { key: "slippage", label: "Slippage", value: q.slippageBps === null ? "Set automatically by Jupiter" : `${q.slippageBps / 100}%, set automatically by Jupiter` },
    { key: "network_fee", label: "Network fee", value: `${sol(sigAndPrio)}${q.network.paidBySender ? "" : " (not paid by you)"}` },
    { key: "ata_rent", label: "Recipient USDC account rent", value: rent },
    {
      key: "total_cost",
      label: "Total cost",
      value: `${input(q.totalSenderCost.inputAmountBaseUnits)} + ${sol(q.totalSenderCost.solLamports)}`,
    },
  ];
}
