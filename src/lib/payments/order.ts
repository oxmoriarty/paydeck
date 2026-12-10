import { deriveAta, SPL_TOKEN_ACCOUNT_SIZE } from "../solana/ata";
import { parseTransaction, TxParseError, type ParsedTransaction } from "../solana/transaction";
import type { OrderResponse } from "../jupiter/types";

export type OrderRejection =
  | "order_mismatch"
  | "no_transaction"
  | "insufficient_funds"
  | "insufficient_sol"
  | "below_gasless_minimum"
  | "recipient_ata_missing"
  | "build_failed"
  | "unsupported_transaction"
  | "taker_not_signer"
  | "recipient_ata_not_in_transaction"
  | "bad_expiry";

/** /order errorCode meanings depend on the router (https://dev.jup.ag/docs/swap/order-and-execute.md#order-error-codes). */
export function orderErrorReason(router: string, code: number | undefined): OrderRejection {
  if (router === "jupiterz") return code === 1 ? "insufficient_funds" : code === 2 ? "recipient_ata_missing" : "build_failed";
  return code === 1 ? "insufficient_funds" : code === 2 ? "insufficient_sol" : code === 3 ? "below_gasless_minimum" : "build_failed";
}

export interface OrderExpectation {
  inputMint: string;
  outputMint: string;
  amount: string;
  taker: string;
  recipientWallet: string;
  usdcTokenProgram: string;
}

export type OrderValidation =
  | { ok: true; tx: ParsedTransaction; lastValidBlockHeight: string | null; expireAtMs: number | null }
  | { ok: false; reason: OrderRejection };

/** Validates a Jupiter /order response against what the server asked for. Nothing is trusted by default. */
export async function validateOrder(order: OrderResponse, exp: OrderExpectation): Promise<OrderValidation> {
  if (order.inputMint !== exp.inputMint || order.outputMint !== exp.outputMint || order.inAmount !== exp.amount) {
    return { ok: false, reason: "order_mismatch" };
  }
  if (order.taker && order.taker !== exp.taker) return { ok: false, reason: "order_mismatch" };
  if (order.swapMode && order.swapMode !== "ExactIn") return { ok: false, reason: "order_mismatch" };
  const out = BigInt(order.outAmount);
  if (out <= 0n) return { ok: false, reason: "order_mismatch" };
  if (order.otherAmountThreshold !== undefined && BigInt(order.otherAmountThreshold) > out) return { ok: false, reason: "order_mismatch" };
  if (order.transactionVersion !== undefined && order.transactionVersion !== 0) return { ok: false, reason: "unsupported_transaction" };
  if (!order.transaction) {
    return { ok: false, reason: order.transaction === "" ? orderErrorReason(order.router, order.errorCode) : "no_transaction" };
  }

  let tx: ParsedTransaction;
  try {
    tx = parseTransaction(order.transaction);
  } catch (e) {
    return { ok: false, reason: e instanceof TxParseError && e.code === "unsupported_version" ? "unsupported_transaction" : "build_failed" };
  }
  const idx = tx.accountKeys.indexOf(exp.taker);
  if (idx < 0 || idx >= tx.numRequiredSignatures) return { ok: false, reason: "taker_not_signer" };
  // Defense in depth before the payer signs: the recipient's USDC ATA must appear in the message.
  const ata = await deriveAta(exp.recipientWallet, exp.usdcTokenProgram, exp.outputMint);
  if (!tx.accountKeys.includes(ata)) return { ok: false, reason: "recipient_ata_not_in_transaction" };

  let expireAtMs: number | null = null;
  if (order.expireAt !== undefined) {
    const t = Date.parse(order.expireAt);
    if (!Number.isFinite(t)) return { ok: false, reason: "bad_expiry" };
    expireAtMs = t;
  }
  return { ok: true, tx, lastValidBlockHeight: order.lastValidBlockHeight ?? null, expireAtMs };
}

export { SPL_TOKEN_ACCOUNT_SIZE };

export const ORDER_REJECTION_TEXT: Record<OrderRejection, string> = {
  order_mismatch: "The swap quote did not match the request. Try again.",
  no_transaction: "No executable route was found for this token and amount.",
  insufficient_funds: "Your wallet does not have enough of this token.",
  insufficient_sol: "Your wallet does not have enough SOL for network fees.",
  below_gasless_minimum: "This amount is too small to swap.",
  recipient_ata_missing: "The recipient's USDC account could not be prepared for this route. Try again.",
  build_failed: "The swap transaction could not be built. Try again.",
  unsupported_transaction: "The swap transaction format is not supported.",
  taker_not_signer: "The swap transaction did not match your wallet. Try again.",
  recipient_ata_not_in_transaction: "The swap transaction did not match the recipient. Try again.",
  bad_expiry: "The swap quote has an invalid expiry. Try again.",
};
