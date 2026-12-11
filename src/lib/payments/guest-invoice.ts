import { createHash, randomBytes } from "node:crypto";
import { deriveAta } from "../solana/ata";
import { RpcError } from "../solana/rpc";
import { buildUsdcTransfer } from "../solana/transfer";
import { USDC_DECIMALS } from "../invoices/settlement";
import type { InvoiceRow } from "../invoices/types";
import { DIRECT_ROUTER, newReference, toView, type Failure, type PaymentView } from "./service";
import { StoreError } from "./store";
import type { TargetDeps } from "./targets";

/**
 * Guest checkout for a merchant invoice. A guest has no Paydeck account: the connected external Solana
 * wallet is the payer identity for this one payment only. The guest can pay in USDC only, as a direct
 * SPL transfer built here. No swap provider is involved. The amount, the recipient wallet (the invoice's
 * immutable snapshot) and the currency come from the invoice on the server. The request carries
 * nothing the guest could use to change them.
 */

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
}

const fail = (status: number, error: string, message: string): Failure => ({ ok: false, status, error, message });

/** One answer for every invoice that cannot be paid, so the endpoint cannot be used to learn which references exist. */
export const INVOICE_UNAVAILABLE = () => fail(404, "invoice_unavailable", "This invoice is not available.");

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function payable(inv: InvoiceRow | null, now: number): inv is InvoiceRow & { merchant_wallet: string } {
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
  const summary = (payment: PaymentView, transaction: string | null, requestId: string | null, replayed: boolean): GuestOrderCreated => ({
    ok: true,
    replayed,
    payment,
    transaction,
    requestId,
    payerWallet: input.payerWallet,
    recipient,
    amountUsdcBaseUnits: amount.toString(),
    minimumUsdcBaseUnits: minimum.toString(),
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
    return summary(toView(existing), live ? existing.order_transaction : null, live ? existing.jupiter_request_id : null, true);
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
  summary: (payment: PaymentView, transaction: string | null, requestId: string | null, replayed: boolean) => GuestOrderCreated,
): Promise<GuestOrderCreated | Failure> {
  const { store, rpc, config } = deps.payments;
  const now = deps.now ? deps.now() : Date.now();

  let sourceAtaBalance;
  let recipientAtaExists: boolean;
  let blockhash: { blockhash: string; lastValidBlockHeight: bigint };
  try {
    const payerAta = await deriveAta(input.payerWallet, config.usdcTokenProgram, config.usdcMint);
    const recipientAta = await deriveAta(inv.merchant_wallet, config.usdcTokenProgram, config.usdcMint);
    [sourceAtaBalance, recipientAtaExists, blockhash] = await Promise.all([rpc.getTokenAccount(payerAta), rpc.accountExists(recipientAta), rpc.getLatestBlockhash()]);
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "chain_unavailable", "The network is busy. Try again shortly.");
    throw e;
  }
  // Spendable USDC: an initialized (not frozen) USDC account owned by the guest wallet with enough balance.
  const spendable =
    sourceAtaBalance !== null &&
    sourceAtaBalance.mint === config.usdcMint &&
    sourceAtaBalance.owner === input.payerWallet &&
    sourceAtaBalance.state === "initialized" &&
    sourceAtaBalance.amount >= amount;
  if (!spendable) return fail(422, "insufficient_usdc", "Your wallet does not have enough USDC for this invoice.");

  const built = await buildUsdcTransfer({
    sender: input.payerWallet,
    recipient: inv.merchant_wallet,
    usdcMint: config.usdcMint,
    usdcTokenProgram: config.usdcTokenProgram,
    amountBaseUnits: amount,
    decimals: USDC_DECIMALS,
    recentBlockhash: blockhash.blockhash,
    createRecipientAta: !recipientAtaExists,
  });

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
      output_mint: config.usdcMint,
      output_token_program: config.usdcTokenProgram,
      jupiter_request_id: requestId,
      jupiter_router: DIRECT_ROUTER,
      recent_blockhash: blockhash.blockhash,
      last_valid_block_height: blockhash.lastValidBlockHeight.toString(),
      order_expires_at: expiresAt.toISOString(),
      order_transaction: built.transactionBase64,
      quote: { kind: "direct_usdc_transfer", amountUsdcBaseUnits: amount.toString(), recipientAccountCreated: !recipientAtaExists },
      required_target_usdc_base_units: inv.settlement_target_usdc_base_units,
      required_minimum_usdc_base_units: inv.minimum_settlement_usdc_base_units,
    });
    return summary(toView(payment), built.transactionBase64, requestId, false);
  } catch (e) {
    if (e instanceof StoreError && e.code === "rejected") return INVOICE_UNAVAILABLE();
    throw e;
  }
}
