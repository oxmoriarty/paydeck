import { deriveAta, SPL_TOKEN_ACCOUNT_SIZE } from "../solana/ata";
import { parseTransaction, TxParseError, type ParsedTransaction } from "../solana/transaction";
import { decodeMessage } from "../solana/message-compare";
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
  | "lookup_table_unresolved"
  | "quote_expired"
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
  /** Wall clock in ms, for the expiry check. Defaults to Date.now(). */
  nowMs?: number;
}

/** Reads the address lookup table contents from chain through the server's own RPC. Null when the table does not exist. */
export type LoadLookupTable = (address: string) => Promise<readonly string[] | null>;

/** Unix timestamps below this are seconds, at or above it milliseconds. 1e12 ms is 2001-09-09, 1e12 s is year 33658. */
export const UNIX_MS_THRESHOLD = 1e12;

/**
 * Parses Jupiter's `expireAt` (documented only as "Quote expiration timestamp for RFQ swaps", type string, no unit).
 * Accepts a number or numeric string as Unix seconds or milliseconds (told apart by UNIX_MS_THRESHOLD) and an ISO 8601
 * string. Returns epoch milliseconds, or null when the value is not a valid time.
 */
export function parseExpireAt(value: string | number): number | null {
  let raw: number;
  if (typeof value === "number") raw = value;
  else {
    const v = value.trim();
    if (/^\d+(\.\d+)?$/.test(v)) raw = Number(v);
    else if (/^\d{4}-\d{2}-\d{2}/.test(v)) return Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;
    else return null;
  }
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const ms = raw < UNIX_MS_THRESHOLD ? raw * 1000 : raw;
  // Reject anything that is not a plausible Date (year 275760 limit).
  return Number.isFinite(new Date(ms).getTime()) ? Math.round(ms) : null;
}

/**
 * True when `ata` is an account of the message, counting accounts loaded from address lookup tables (v0). A table that
 * cannot be loaded, or an index out of range, returns "unresolved" so the caller refuses.
 */
async function messageHasAccount(tx: ParsedTransaction, ata: string, loadTable: LoadLookupTable | undefined): Promise<boolean | "unresolved"> {
  if (tx.accountKeys.includes(ata)) return true;
  if (tx.version !== 0) return false;
  const decoded = decodeMessage(tx.messageBytes);
  if (!decoded) return "unresolved";
  if (decoded.lookups.length === 0) return false;
  if (!loadTable) return "unresolved";
  let found = false;
  for (const l of decoded.lookups) {
    let table: readonly string[] | null;
    try {
      table = await loadTable(l.table);
    } catch {
      return "unresolved";
    }
    if (!table) return "unresolved";
    for (const idx of [...l.writable, ...l.readonly]) {
      const key = table[idx];
      if (key === undefined) return "unresolved";
      if (key === ata) found = true;
    }
  }
  return found;
}

export type OrderValidation =
  | { ok: true; tx: ParsedTransaction; lastValidBlockHeight: string | null; expireAtMs: number | null }
  | { ok: false; reason: OrderRejection };

/** Validates a Jupiter /order response against what the server asked for. Nothing is trusted by default. */
export async function validateOrder(order: OrderResponse, exp: OrderExpectation, loadTable?: LoadLookupTable): Promise<OrderValidation> {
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
  // A v0 message may load it from an address lookup table, so those entries count. Unreadable tables refuse.
  const has = await messageHasAccount(tx, ata, loadTable);
  if (has === "unresolved") return { ok: false, reason: "lookup_table_unresolved" };
  if (!has) return { ok: false, reason: "recipient_ata_not_in_transaction" };

  let expireAtMs: number | null = null;
  if (order.expireAt !== undefined) {
    const t = parseExpireAt(order.expireAt);
    if (t === null) return { ok: false, reason: "bad_expiry" };
    if (t <= (exp.nowMs ?? Date.now())) return { ok: false, reason: "quote_expired" };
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
  lookup_table_unresolved: "The swap transaction could not be checked against the recipient. Try again.",
  quote_expired: "The swap quote expired. Try again.",
  bad_expiry: "The swap quote has an invalid expiry. Try again.",
};
