import { createHash, randomBytes } from "node:crypto";
import type { InvoiceRow } from "../invoices/types";
import { DIRECT_ROUTER, prepareDirectUsdcTransfer } from "./direct-usdc";
import type { QuoteBreakdown } from "./quote";
import { newReference, toView, type Failure, type PaymentView } from "./service";
import { StoreError } from "./store";
import type { TargetDeps } from "./targets";

/**
 * Guest checkout for a merchant invoice. A guest has no Paydeck account: the connected external Solana
 * wallet is the payer identity for this one payment only. The guest can pay in USDC only, as a direct
 * SPL transfer built here. No swap provider is involved. The amount, the recipient wallet (the invoice's
 * immutable snapshot) and the currency come from the invoice on the server. The request carries
 * nothing the guest could use to change them.
 */

/** Orders stored before the direct transfer quote existed hold a different shape. Anything that is not a full quote is dropped. */
export function currentQuote(value: unknown): QuoteBreakdown | undefined {
  const q = value as { network?: { signatureFeeLamports?: unknown; prioritizationFeeLamports?: unknown } } | null;
  return q && typeof q === "object" && q.network && typeof q.network === "object" && typeof q.network.signatureFeeLamports === "number" && typeof q.network.prioritizationFeeLamports === "number"
    ? (value as QuoteBreakdown)
    : undefined;
}

export interface GuestInvoiceOrderInput {
  invoiceReference: string;
  payerWallet: string;
  /** Optional. Anything other than the configured USDC mint is refused. */
  inputMint?: string;
  idempotencyKey: string;
}

export interface GuestOrderCreated {
  ok: true;
  replayed: boolean;
  payment: PaymentView;
  /** Base64 unsigned transfer. Present only while the order is awaiting a signature. */
  transaction: string | null;
  requestId: string | null;
  payerWallet: string;
  /** Shown to the guest before signing. The wallet is the immutable invoice snapshot. */
  recipient: { merchantName: string; wallet: string };
  amountUsdcBaseUnits: string;
  minimumUsdcBaseUnits: string;
  /** Review figures for the guest: network fee and the merchant account rent as separate amounts. Null on a replay without a live order. */
  quote: QuoteBreakdown | null;
}

const fail = (status: number, error: string, message: string): Failure => ({ ok: false, status, error, message });

/** One answer for every invoice that cannot be paid, so the endpoint cannot be used to learn which references exist. */
export const INVOICE_UNAVAILABLE = () => fail(404, "invoice_unavailable", "This invoice is not available.");

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function payable(inv: InvoiceRow | null, now: number): inv is InvoiceRow & { merchant_wallet: string } {
  return !!inv && !!inv.merchant_wallet && inv.status === "open" && Date.parse(inv.expires_at) > now;
}

export async function createGuestInvoiceOrder(deps: TargetDeps, input: GuestInvoiceOrderInput): Promise<GuestOrderCreated | Failure> {
  const { store, config } = deps.payments;
  const now = deps.now ? deps.now() : Date.now();

  if (input.inputMint !== undefined && input.inputMint !== config.usdcMint) {
    return fail(422, "guest_usdc_only", "Guest checkout accepts USDC only. Log in to pay with another token.");
  }
  const inv = await deps.invoices.store.getInvoice(input.invoiceReference);
  if (!payable(inv, now)) return INVOICE_UNAVAILABLE();
  if (inv.merchant_wallet === input.payerWallet) return fail(422, "self_payment", "You cannot pay your own wallet.");

  const amount = BigInt(inv.settlement_target_usdc_base_units);
  const minimum = BigInt(inv.minimum_settlement_usdc_base_units);
  const recipient = { merchantName: inv.business_name ?? "Merchant", wallet: inv.merchant_wallet };
  const summary = (payment: PaymentView, transaction: string | null, requestId: string | null, replayed: boolean, quote?: QuoteBreakdown): GuestOrderCreated => ({
    ok: true,
    replayed,
    payment,
    transaction,
    requestId,
    payerWallet: input.payerWallet,
    recipient,
    amountUsdcBaseUnits: amount.toString(),
    minimumUsdcBaseUnits: minimum.toString(),
    quote: quote ?? null,
  });

  const scope = `payment-order:guest:${input.payerWallet}`;
  const hash = sha256(JSON.stringify([inv.merchant_wallet, config.usdcMint, amount.toString(), inv.id]));
  const claim = await store.claimIdempotency(scope, input.idempotencyKey, hash);
  if (!claim.created) {
    if (claim.requestHash !== hash) return fail(422, "idempotency_conflict", "This key was already used for a different request.");
    if (!claim.responseReference) return fail(409, "in_progress", "This request is already being processed.");
    const existing = await store.get(claim.responseReference);
    if (!existing || existing.payer_user_id !== null || existing.payer_wallet_address !== input.payerWallet) return fail(404, "not_found", "Payment not found.");
    const live = existing.payment_status === "awaiting_signature" && !!existing.order_transaction && !(existing.order_expires_at && Date.parse(existing.order_expires_at) <= now);
    const quote = live ? currentQuote(existing.quote) : undefined;
    // An order stored before the current quote shape cannot be shown or signed safely: ask for a fresh one.
    if (live && !quote) return fail(409, "order_outdated", "This order was created by an older version. Start again for a fresh order.");
    return summary(toView(existing), live ? existing.order_transaction : null, live ? existing.jupiter_request_id : null, true, quote);
  }

  try {
    const result = await build(deps, inv, input, amount, summary);
    if (!result.ok) {
      await store.releaseIdempotency(scope, input.idempotencyKey);
      return result;
    }
    await store.completeIdempotency(scope, input.idempotencyKey, result.payment.reference);
    return result;
  } catch (e) {
    await store.releaseIdempotency(scope, input.idempotencyKey);
    throw e;
  }
}

async function build(
  deps: TargetDeps,
  inv: InvoiceRow & { merchant_wallet: string },
  input: GuestInvoiceOrderInput,
  amount: bigint,
  summary: (payment: PaymentView, transaction: string | null, requestId: string | null, replayed: boolean, quote?: QuoteBreakdown) => GuestOrderCreated,
): Promise<GuestOrderCreated | Failure> {
  const { store, config } = deps.payments;
  const now = deps.now ? deps.now() : Date.now();

  // The guest pays the full invoice amount (not the minimum), and must hold the SOL for the network fee and any account rent.
  const prepared = await prepareDirectUsdcTransfer(deps.payments, { payerWallet: input.payerWallet, recipientWallet: inv.merchant_wallet, amountBaseUnits: amount });
  if (!prepared.ok) return prepared;

  const requestId = `direct_${randomBytes(15).toString("base64url")}`;
  const expiresAt = new Date(Math.min(now + config.orderExpirySeconds * 1000, Date.parse(inv.expires_at)));
  try {
    const payment = await store.createPayment({
      reference: newReference(),
      payer_user_id: null,
      payer_wallet_address: input.payerWallet,
      recipient_user_id: inv.merchant_user_id,
      recipient_wallet_address: inv.merchant_wallet,
      invoice_id: inv.id,
      input_mint: config.usdcMint,
      input_token_program: config.usdcTokenProgram,
      input_amount_base_units: amount.toString(),
      input_symbol: "USDC",
      input_name: "USD Coin",
      input_decimals: 6,
      output_mint: config.usdcMint,
      output_token_program: config.usdcTokenProgram,
      jupiter_request_id: requestId,
      jupiter_router: DIRECT_ROUTER,
      recent_blockhash: prepared.blockhash,
      last_valid_block_height: prepared.lastValidBlockHeight.toString(),
      order_expires_at: expiresAt.toISOString(),
      order_transaction: prepared.transactionBase64,
      quote: prepared.quote,
      required_target_usdc_base_units: inv.settlement_target_usdc_base_units,
      required_minimum_usdc_base_units: inv.minimum_settlement_usdc_base_units,
    });
    return summary(toView(payment), prepared.transactionBase64, requestId, false, prepared.quote);
  } catch (e) {
    if (e instanceof StoreError && e.code === "rejected") return INVOICE_UNAVAILABLE();
    throw e;
  }
}
