import { createHash, randomBytes } from "node:crypto";
import { JupiterError, type ExecuteOutcome, type JupiterClient } from "../jupiter/client";
import { evaluateEligibility, REASON_TEXT, type RejectionCode } from "../market/eligibility";
import type { MarketService } from "../market/service";
import { hasTransferFeeExtension, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../solana/mint-policy";
import { effectiveTransferFee, grossAmountForNet, transferFeeOf, type TransferFee } from "../solana/transfer-fee";
import { deriveAta, SPL_TOKEN_ACCOUNT_SIZE } from "../solana/ata";
import { RpcError, type SolanaRpc } from "../solana/rpc";
import { isPresentSignature, knownSignature, parseTransaction, signedBy, TxParseError } from "../solana/transaction";
import { compareOrderedMessageWithTables } from "../solana/message-compare";
import { noteJupiterzRefused, shouldExcludeJupiterz } from "./route-exclusions";
import { excludesJupiterzFor, parseOrderWallet } from "./route-wallet";
import { locateSignatureByBlockhash, verifyFinalizedPayment, type VerificationExpectation } from "../solana/verify-payment";
import { FRESH_MAX_MS } from "../market/config";
import { DIRECT_ROUTER, prepareDirectUsdcTransfer } from "./direct-usdc";
import { DIRECT_TOKEN_ROUTER, inspectSendAsIs, prepareSendAsIsTransfer, sendAsIsRejectionText } from "./send-as-is";
import type { RecipientGets } from "../account/preferences";
import type { TransferExtras } from "../solana/transfer";
import { calculateInvoiceInput, netExpectedUsdc, worstCaseOutput } from "./invoice-calc";
import { ORDER_REJECTION_TEXT, validateOrder, type OrderRejection } from "./order";
import { buildQuote, type InvoiceQuote, type QuoteBreakdown } from "./quote";
import { backoffSeconds, MAX_RECONCILE_ATTEMPTS, RECONCILE_LEASE_SECONDS, type AttemptTrigger, type TemporaryReason } from "./retry-policy";
import { StoreError, type PaymentStore } from "./store";
import { failureText, IN_FLIGHT_STATUSES, type PaymentRow, type PaymentStatus } from "./types";
import { logError, logInfo, logWarn } from "../log";

export interface PaymentDeps {
  store: PaymentStore;
  jupiter: Pick<JupiterClient, "getOrder" | "execute">;
  rpc: SolanaRpc;
  market: Pick<MarketService, "checkEligibility"> & Partial<Pick<MarketService, "snapshot" | "inspectMints">>;
  /** Payer spendable and frozen balance for a mint (RPC). When set, an insufficient balance rejects the order server side. */
  balanceOf?: (wallet: string, mint: string) => Promise<{ spendable: bigint; frozen: bigint }>;
  config: {
    usdcMint: string;
    usdcTokenProgram: string;
    /** Product cap on how long an order may wait for a signature. Not a Jupiter lifetime. */
    orderExpirySeconds: number;
    /** TOKEN_2022_TRANSFER_FEE_SUPPORT. Default off: a token with a transfer fee is rejected as unsupported. */
    transferFeeSupport?: boolean;
  };
  now?: () => number;
}

export { DIRECT_ROUTER, DIRECT_TOKEN_ROUTER };

/** A direct transfer (USDC or Send as is): signed by the payer, broadcast through RPC, no swap provider. */
export const ORDER_UPDATED_MESSAGE = "This payment was updated. Review it again before sending.";
export const WALLET_CHECKS_ROUTE_MESSAGE = "Your wallet added extra checks this route does not allow, so Paydeck did not send it. Nothing was charged. Try again; Paydeck will pick a different route.";
export const WALLET_CHANGED_MESSAGE = "Your wallet changed or did not sign this payment, so Paydeck did not send it. Nothing was charged. Try again.";
const isDirectRouter = (router: string | null) => router === DIRECT_ROUTER || router === DIRECT_TOKEN_ROUTER;

export type Failure = {
  ok: false;
  status: number;
  error: string;
  message: string;
  reasons?: { code: string; message: string }[];
  /** Base unit strings that help the payer act (for example the input an invoice needs). Never secrets. */
  detail?: Record<string, string>;
};
const fail = (status: number, error: string, message: string, reasons?: Failure["reasons"], detail?: Failure["detail"]): Failure => ({ ok: false, status, error, message, reasons, detail });

/** Extra /order calls allowed when a quote arrives already expired. */
const MAX_EXPIRED_REQUOTES = 2;

/** Thrown inside the invoice quote loop so a rejected order stops the search with its reason. */
class OrderRejected extends Error {
  constructor(public reason: OrderRejection) {
    super(reason);
  }
}

/** Client safe projection. Never includes the order transaction, evidence or internal ids. */
export interface PaymentView {
  reference: string;
  status: PaymentStatus;
  verification: PaymentRow["verification_status"];
  inputMint: string;
  inputAmountBaseUnits: string | null;
  signature: string | null;
  /** Actual USDC received, only present after finalized backend verification. */
  receivedUsdcBaseUnits: string | null;
  submittedAt: string | null;
  finalizedAt: string | null;
  failure: string | null;
  orderExpiresAt: string | null;
}

export function toView(p: PaymentRow): PaymentView {
  return {
    reference: p.reference,
    status: p.payment_status,
    verification: p.verification_status,
    inputMint: p.input_mint,
    inputAmountBaseUnits: p.input_amount_base_units,
    signature: p.transaction_signature,
    receivedUsdcBaseUnits: p.verification_status === "verified" ? p.output_usdc_value : null,
    submittedAt: p.submitted_at,
    finalizedAt: p.finalized_at,
    failure: failureText(p.failure_code),
    orderExpiresAt: p.order_expires_at,
  };
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const nowOf = (d: PaymentDeps) => (d.now ? d.now() : Date.now());
export const newReference = () => `pay_${randomBytes(18).toString("base64url")}`;

// ---------------------------------------------------------------------------
// Order creation
// ---------------------------------------------------------------------------

/** A payment that must deliver at least `minimumUsdcBaseUnits` (an invoice). */
export interface Requirement {
  minimumUsdcBaseUnits: bigint;
  targetUsdcBaseUnits: bigint;
}

export interface CreateOrderInput {
  /** userId is null for guest invoice checkout. The guest wallet is the payer identity for this payment only. */
  payer: { userId: string | null; wallet: string };
  /** Resolved server side from the verified wallet table. Never taken from the client. */
  recipient: { userId: string | null; wallet: string };
  inputMint: string;
  /**
   * Payer chosen input amount. Required for a plain payment. IGNORED when `requirement` is set: an invoice
   * order always calculates the input on the server from the invoice minimum (see invoice-calc.ts).
   */
  inputAmountBaseUnits?: bigint;
  idempotencyKey: string;
  /**
   * What the recipient gets when the payer pays with a token other than USDC. `send_as_is` transfers the exact token (no swap).
   * Anything else, and always for an invoice, keeps the Jupiter conversion to USDC. Ignored for USDC.
   */
  recipientGets?: RecipientGets;
  /**
   * Solana Pay references and memo. Only a direct transfer (USDC, or Send as is) can carry them: a swap through Jupiter
   * cannot, so the order is refused rather than silently dropping them.
   */
  extras?: TransferExtras;
  /** Server resolved links. Never taken from the client as ids. */
  invoiceId?: string;
  requirement?: Requirement;
  /** Wallet the payer says it will sign with (catalog id or "embedded"). Untrusted. Only narrows the Jupiter route set (D-48). */
  signingWallet?: string;
}

export interface OrderCreated {
  ok: true;
  replayed: boolean;
  payment: PaymentView;
  /** Base64 unsigned transaction. Present only while the order is still awaiting signature. */
  transaction: string | null;
  requestId: string | null;
  quote: QuoteBreakdown | null;
  /** Present for invoice orders. */
  requirement?: RequirementCheck;
}

/** Strings so the client never rounds base units. */
export interface RequirementCheck {
  targetUsdcBaseUnits: string;
  minimumUsdcBaseUnits: string;
  expectedUsdcBaseUnits: string;
  /** True when even the worst case after slippage still meets the minimum. */
  worstCaseMeetsMinimum: boolean;
}

export async function createOrder(deps: PaymentDeps, input: CreateOrderInput): Promise<OrderCreated | Failure> {
  const { store } = deps;
  // Swap orders need an account. Guest checkout is a separate USDC only direct transfer (guest-invoice.ts).
  if (input.payer.userId === null) return fail(401, "unauthorized", "Sign in to continue.");
  if (input.recipient.wallet === input.payer.wallet) return fail(422, "self_payment", "You cannot pay your own wallet.");

  if (!input.requirement && (input.inputAmountBaseUnits === undefined || input.inputAmountBaseUnits <= 0n)) {
    return fail(422, "amount_required", "Enter an amount to send.");
  }

  const scope = `payment-order:${input.payer.userId ?? `guest:${input.payer.wallet}`}`;
  const sendAsIs = wantsSendAsIs(deps, input);
  const extras = hasExtras(input.extras) ? input.extras : undefined;
  if (extras) {
    if (input.requirement || (input.inputMint !== deps.config.usdcMint && !sendAsIs)) {
      return fail(422, "transfer_request_unsupported", "This Solana Pay request can only be paid as is, in the requested token.");
    }
    const taken = [input.payer.wallet, input.recipient.wallet];
    if ((extras.references ?? []).some((r) => taken.includes(r))) return fail(422, "reference_invalid", "The Solana Pay request is not valid.");
  }
  const hash = sha256(
    JSON.stringify([
      input.recipient.wallet,
      input.inputMint,
      input.requirement ? "calculated" : (input.inputAmountBaseUnits ?? 0n).toString(),
      input.invoiceId ?? null,
      // Added only for Send as is, so a retry of an older request keeps the hash it had.
      ...(sendAsIs ? ["send_as_is"] : []),
      ...(extras ? ["extras", extras.references ?? [], extras.memo ?? null] : []),
    ]),
  );
  const claim = await store.claimIdempotency(scope, input.idempotencyKey, hash);
  if (!claim.created) {
    if (claim.requestHash !== hash) return fail(422, "idempotency_conflict", "This key was already used for a different request.");
    if (!claim.responseReference) return fail(409, "in_progress", "This request is already being processed.");
    const existing = await store.get(claim.responseReference);
    if (!existing || existing.payer_user_id !== input.payer.userId || existing.payer_wallet_address !== input.payer.wallet) return fail(404, "not_found", "Payment not found.");
    const live = existing.payment_status === "awaiting_signature" && existing.order_transaction && !isExpired(deps, existing);
    return {
      ok: true,
      replayed: true,
      payment: toView(existing),
      transaction: live ? existing.order_transaction : null,
      requestId: live ? existing.jupiter_request_id : null,
      quote: live ? (existing.quote as QuoteBreakdown) : null,
    };
  }

  const release = async () => {
    await store.releaseIdempotency(scope, input.idempotencyKey);
  };
  try {
    const result = await buildOrder(deps, input);
    if (!result.ok) {
      await release();
      return result;
    }
    await store.completeIdempotency(scope, input.idempotencyKey, result.payment.reference);
    return result;
  } catch (e) {
    await release();
    throw e;
  }
}

const hasExtras = (e: TransferExtras | undefined): e is TransferExtras => !!e && ((e.references?.length ?? 0) > 0 || !!e.memo);

/** Send as is applies to a plain payment in a token other than USDC. An invoice always settles USDC. */
function wantsSendAsIs(deps: PaymentDeps, input: CreateOrderInput): boolean {
  return input.recipientGets === "send_as_is" && !input.requirement && input.inputMint !== deps.config.usdcMint;
}

function isExpired(deps: PaymentDeps, p: PaymentRow): boolean {
  return p.order_expires_at !== null && Date.parse(p.order_expires_at) <= nowOf(deps);
}

function jupiterFailure(e: unknown): Failure | null {
  if (e instanceof OrderRejected) return fail(422, `order_${e.reason}`, ORDER_REJECTION_TEXT[e.reason]);
  if (e instanceof JupiterError) {
    if (e.code === "rate_limited") return fail(503, "busy", "Quotes are busy right now. Try again in a few seconds.");
    return fail(503, "route_unavailable", "A quote is unavailable right now. Try again shortly.");
  }
  return null;
}

/**
 * A signed in payer paying in USDC: a direct transfer, no Jupiter, no market, route, liquidity or price impact checks.
 * An invoice is paid in full (the invoice's USDC amount, not the lower minimum). The payment is still settled only
 * after independent verification of the finalized transaction, like every other payment.
 */
async function buildDirectOrder(deps: PaymentDeps, input: CreateOrderInput): Promise<OrderCreated | Failure> {
  const { store, config } = deps;
  const invoiceReq = input.requirement;
  const amount = invoiceReq ? invoiceReq.targetUsdcBaseUnits : (input.inputAmountBaseUnits as bigint);
  if (amount <= 0n || amount > 0xffff_ffff_ffff_ffffn) return fail(422, "amount_invalid", "The amount is not valid.");
  const prepared = await prepareDirectUsdcTransfer(deps, { payerWallet: input.payer.wallet, recipientWallet: input.recipient.wallet, amountBaseUnits: amount, extras: input.extras });
  if (!prepared.ok) return prepared;

  const requestId = `direct_${randomBytes(15).toString("base64url")}`;
  const expiresAt = new Date(nowOf(deps) + config.orderExpirySeconds * 1000);
  const quote: QuoteBreakdown = invoiceReq
    ? {
        ...prepared.quote,
        invoice: {
          targetUsdcBaseUnits: invoiceReq.targetUsdcBaseUnits.toString(),
          minimumUsdcBaseUnits: invoiceReq.minimumUsdcBaseUnits.toString(),
          netExpectedUsdcBaseUnits: amount.toString(),
          worstCaseUsdcBaseUnits: amount.toString(),
          spendableBaseUnits: null,
          inputDecimals: 6,
          estimateInputBaseUnits: amount.toString(),
          quotesUsed: 0,
        },
      }
    : prepared.quote;
  let payment: PaymentRow;
  try {
    payment = await store.createPayment({
      reference: newReference(),
      payer_user_id: input.payer.userId,
      payer_wallet_address: input.payer.wallet,
      recipient_user_id: input.recipient.userId,
      recipient_wallet_address: input.recipient.wallet,
      invoice_id: input.invoiceId ?? null,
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
      quote,
      required_target_usdc_base_units: invoiceReq?.targetUsdcBaseUnits.toString() ?? null,
      required_minimum_usdc_base_units: invoiceReq?.minimumUsdcBaseUnits.toString() ?? null,
    });
  } catch (e) {
    if (e instanceof StoreError && e.code === "rejected") return fail(409, "target_unavailable", "This invoice can no longer be paid.");
    throw e;
  }
  return {
    ok: true,
    replayed: false,
    payment: toView(payment),
    transaction: prepared.transactionBase64,
    requestId,
    quote,
    requirement: invoiceReq
      ? {
          targetUsdcBaseUnits: invoiceReq.targetUsdcBaseUnits.toString(),
          minimumUsdcBaseUnits: invoiceReq.minimumUsdcBaseUnits.toString(),
          expectedUsdcBaseUnits: amount.toString(),
          worstCaseMeetsMinimum: true,
        }
      : undefined,
  };
}

/**
 * A signed in payer sending a token other than USDC as is: a direct transfer of exactly that token to the recipient.
 * No Jupiter, no route, liquidity or price impact checks. It needs a current CoinGecko price and a token the Token-2022
 * policy accepts. Settlement happens only after independent verification of the finalized transaction.
 */
async function buildSendAsIsOrder(deps: PaymentDeps, input: CreateOrderInput): Promise<OrderCreated | Failure> {
  const { store, config } = deps;
  const amount = input.inputAmountBaseUnits as bigint;
  if (amount <= 0n || amount > 0xffff_ffff_ffff_ffffn) return fail(422, "amount_invalid", "The amount is not valid.");
  const inspected = await inspectSendAsIs(deps, input.inputMint);
  if (!inspected.ok) {
    if (inspected.unavailable) return fail(503, "market_unavailable", "Token data is unavailable right now. Try again shortly.");
    return fail(
      422,
      "token_ineligible",
      "This token cannot be sent as is.",
      inspected.reasons.map((code) => ({ code, message: sendAsIsRejectionText([code]) })),
    );
  }
  const token = inspected.token;
  const prepared = await prepareSendAsIsTransfer(deps, token, { payerWallet: input.payer.wallet, recipientWallet: input.recipient.wallet, amountBaseUnits: amount, extras: input.extras });
  if (!prepared.ok) return prepared;

  const requestId = `direct_${randomBytes(15).toString("base64url")}`;
  const expiresAt = new Date(nowOf(deps) + config.orderExpirySeconds * 1000);
  const program = token.program ?? TOKEN_PROGRAM;
  let payment: PaymentRow;
  try {
    payment = await store.createPayment({
      reference: newReference(),
      payer_user_id: input.payer.userId,
      payer_wallet_address: input.payer.wallet,
      recipient_user_id: input.recipient.userId,
      recipient_wallet_address: input.recipient.wallet,
      invoice_id: null,
      input_mint: token.mint,
      input_token_program: program,
      input_symbol: token.symbol ?? null,
      input_decimals: token.decimals,
      input_amount_base_units: prepared.grossBaseUnits.toString(),
      output_mint: token.mint,
      output_token_program: program,
      jupiter_request_id: requestId,
      jupiter_router: DIRECT_TOKEN_ROUTER,
      recent_blockhash: prepared.blockhash,
      last_valid_block_height: prepared.lastValidBlockHeight.toString(),
      order_expires_at: expiresAt.toISOString(),
      order_transaction: prepared.transactionBase64,
      quote: prepared.quote,
      required_target_usdc_base_units: null,
      required_minimum_usdc_base_units: null,
    });
  } catch (e) {
    if (e instanceof StoreError && e.code === "rejected") return fail(409, "target_unavailable", "This payment can no longer be made.");
    throw e;
  }
  return { ok: true, replayed: false, payment: toView(payment), transaction: prepared.transactionBase64, requestId, quote: prepared.quote };
}

async function buildOrder(deps: PaymentDeps, input: CreateOrderInput): Promise<OrderCreated | Failure> {
  const { jupiter, rpc, store, config } = deps;
  if (input.inputMint === config.usdcMint) return buildDirectOrder(deps, input);
  if (wantsSendAsIs(deps, input)) return buildSendAsIsOrder(deps, input);
  const invoiceReq = input.requirement;
  // A plain payment uses the payer's amount. An invoice order gates at one base unit (market and mint rules do not
  // depend on size) and re-runs the size dependent rules on the calculated amount below.
  let amount: bigint = invoiceReq ? 1n : (input.inputAmountBaseUnits as bigint);

  // 1. Market and mint gate (CoinGecko plus RPC mint inspection). No route yet.
  let gate;
  let balance: { spendable: bigint; frozen: bigint } | null = null;
  try {
    balance = deps.balanceOf ? await deps.balanceOf(input.payer.wallet, input.inputMint) : null;
    gate = await deps.market.checkEligibility(input.inputMint, amount, undefined, {
      spendableBaseUnits: balance?.spendable,
      frozenBaseUnits: balance?.frozen,
      minimumUsdcBaseUnits: invoiceReq?.minimumUsdcBaseUnits,
    });
  } catch {
    return fail(503, "market_unavailable", "Token data is unavailable right now. Try again shortly.");
  }
  const rejected = (reasons: RejectionCode[], detail?: Failure["detail"]) =>
    fail(422, "token_ineligible", "This token cannot be used for this payment.", reasons.map((code) => ({ code, message: REASON_TEXT[code] })), detail);
  if (gate.result.status === "rejected") return rejected(gate.result.reasons);
  const program = gate.inspection?.program;
  const inputProgram = program === "token" ? TOKEN_PROGRAM : program === "token-2022" ? TOKEN_2022_PROGRAM : null;
  if (!inputProgram) return rejected(["MINT_CHECK_UNAVAILABLE"]);

  // Token-2022 transfer fee. Standard Token mints (and Token-2022 mints without the extension) have no fee step.
  // A fee token needs the single support setting, a fully readable fee schedule and the current epoch from RPC.
  // Anything missing or unexpected makes the token ineligible: it is never treated as a standard token.
  let transferFee: TransferFee | null = null;
  if (hasTransferFeeExtension(gate.inspection)) {
    const schedule = gate.inspection?.transferFeeSchedule ?? null;
    if (!config.transferFeeSupport || !schedule) return rejected(["EXT_TRANSFER_FEE"]);
    try {
      transferFee = effectiveTransferFee(schedule, await rpc.getEpoch());
    } catch (e) {
      if (e instanceof RpcError) return rejected(["EXT_TRANSFER_FEE"]);
      throw e;
    }
  }
  // Plain payment: the amount the payer typed is what must reach the swap, so the token's fee is added on top.
  let intendedNet: bigint | null = null;
  if (transferFee && !invoiceReq) {
    const gross = grossAmountForNet(amount, transferFee);
    if (gross === null) return rejected(["EXT_TRANSFER_FEE"]);
    intendedNet = amount;
    amount = gross;
    if (balance && balance.spendable < amount) {
      return rejected(["INSUFFICIENT_BALANCE"], { requiredInputBaseUnits: amount.toString(), spendableBaseUnits: balance.spendable.toString() });
    }
  }

  // 2. Recipient USDC account and rent, read from chain.
  let ata: string;
  let ataExists: boolean;
  let rent: bigint;
  try {
    ata = await deriveAta(input.recipient.wallet, config.usdcTokenProgram, config.usdcMint);
    [ataExists, rent] = await Promise.all([rpc.accountExists(ata), rpc.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE)]);
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "chain_unavailable", "The network is busy. Try again shortly.");
    throw e;
  }

  // 3. Jupiter ExactIn order with the server resolved receiver.
  const orderWallet = parseOrderWallet(input.signingWallet);
  const walletExcludes = excludesJupiterzFor(orderWallet);
  const noteExcludes = shouldExcludeJupiterz(input.payer.wallet, nowOf(deps));
  const excludeJupiterz = walletExcludes || noteExcludes;
  logInfo("jupiter_route_decision", { wallet: orderWallet ?? "unknown", jupiterzExcluded: excludeJupiterz, reason: walletExcludes ? "wallet" : noteExcludes ? "recent_refusal" : "none" });
  const quoteOnce = async (inAmount: bigint) => {
    const o = await jupiter.getOrder({
      inputMint: input.inputMint,
      outputMint: config.usdcMint,
      amount: inAmount.toString(),
      taker: input.payer.wallet,
      receiver: input.recipient.wallet,
      // Phantom from the start (D-48), or any wallet after a JupiterZ route was refused for this payer (D-45).
      ...(excludeJupiterz ? { excludeRouters: "jupiterz" } : {}),
    });
    const v = await validateOrder(
      o,
      {
        inputMint: input.inputMint,
        outputMint: config.usdcMint,
        amount: inAmount.toString(),
        taker: input.payer.wallet,
        recipientWallet: input.recipient.wallet,
        usdcTokenProgram: config.usdcTokenProgram,
        nowMs: nowOf(deps),
      },
      (a) => rpc.getAddressLookupTable(a),
    );
    if (!v.ok) throw new OrderRejected(v.reason);
    return o;
  };
  // A quote that is already past its RFQ expiry is requoted, within the same bounded number of /order calls as an invoice search.
  const quoteFor = async (inAmount: bigint) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await quoteOnce(inAmount);
      } catch (e) {
        if (!(e instanceof OrderRejected && e.reason === "quote_expired") || attempt >= MAX_EXPIRED_REQUOTES) throw e;
      }
    }
  };
  let order;
  let invoiceQuote: InvoiceQuote | undefined;
  try {
    if (invoiceReq) {
      // The CoinGecko price only seeds the estimate, and it must be fresh. The order decides sufficiency.
      if (gate.market && nowOf(deps) - gate.market.fetchedAt > FRESH_MAX_MS) return rejected(["PRICE_STALE"]);
      const calc = await calculateInvoiceInput({
        minimumUsdcBaseUnits: invoiceReq.minimumUsdcBaseUnits,
        priceUsd: gate.market?.priceUsd ?? null,
        inputDecimals: gate.inspection?.decimals ?? gate.market?.decimals ?? 0,
        spendableBaseUnits: balance ? balance.spendable : null,
        transferFee,
        quote: quoteFor,
        now: () => nowOf(deps),
      });
      if (calc.status === "no_price") return rejected(["PRICE_MISSING"]);
      if (calc.status === "insufficient_balance") {
        return rejected(["INSUFFICIENT_BALANCE"], {
          requiredInputBaseUnits: calc.requiredInputBaseUnits.toString(),
          spendableBaseUnits: calc.spendableBaseUnits.toString(),
        });
      }
      if (calc.status === "not_met") {
        if (calc.reason === "no_worst_case") return fail(422, "quote_unprotected", "This quote cannot guarantee the amount this invoice needs. Try again or choose a different token.");
        if (calc.reason === "budget_exhausted") return fail(503, "busy", "Quotes are busy right now. Try again in a few seconds.");
        return fail(422, "quote_below_minimum", "No route could deliver the amount this invoice needs with this token. Try a different token.");
      }
      order = calc.order;
      amount = calc.inputAmountBaseUnits;
      invoiceQuote = {
        targetUsdcBaseUnits: invoiceReq.targetUsdcBaseUnits.toString(),
        minimumUsdcBaseUnits: invoiceReq.minimumUsdcBaseUnits.toString(),
        netExpectedUsdcBaseUnits: calc.netExpectedUsdcBaseUnits.toString(),
        worstCaseUsdcBaseUnits: calc.worstCaseUsdcBaseUnits.toString(),
        spendableBaseUnits: balance ? balance.spendable.toString() : null,
        inputDecimals: gate.inspection?.decimals ?? gate.market?.decimals ?? 0,
        estimateInputBaseUnits: calc.estimateInputBaseUnits.toString(),
        quotesUsed: calc.steps.length,
      };
    } else {
      order = await quoteFor(amount);
    }
  } catch (e) {
    const f = jupiterFailure(e);
    if (f) return f;
    throw e;
  }
  const valid = await validateOrder(
    order,
    {
      inputMint: input.inputMint,
      outputMint: config.usdcMint,
      amount: amount.toString(),
      taker: input.payer.wallet,
      recipientWallet: input.recipient.wallet,
      usdcTokenProgram: config.usdcTokenProgram,
      nowMs: nowOf(deps),
    },
    (a) => rpc.getAddressLookupTable(a),
  );
  if (!valid.ok) return fail(422, `order_${valid.reason}`, ORDER_REJECTION_TEXT[valid.reason]);

  // 4. Route aware eligibility using the real order's price impact and the size dependent rules at the final amount.
  let requirement: RequirementCheck | undefined;
  if (invoiceReq) {
    // Never present an order as payable unless even its worst case within the slippage limit meets the minimum.
    const net = netExpectedUsdc(BigInt(order.outAmount), amount, transferFee);
    const rawWorst = worstCaseOutput(order);
    const worst = rawWorst === null ? null : netExpectedUsdc(rawWorst, amount, transferFee);
    if (worst === null || worst < invoiceReq.minimumUsdcBaseUnits) {
      return fail(422, "amount_below_requirement", "This amount is too low to cover what is owed. Get a new quote.");
    }
    requirement = {
      targetUsdcBaseUnits: invoiceReq.targetUsdcBaseUnits.toString(),
      minimumUsdcBaseUnits: invoiceReq.minimumUsdcBaseUnits.toString(),
      expectedUsdcBaseUnits: net.toString(),
      worstCaseMeetsMinimum: true,
    };
  }

  const withRoute = evaluateEligibility({
    market: gate.market,
    mint: transferFee && gate.inspection ? { ...gate.inspection, transferFee } : gate.inspection,
    now: nowOf(deps),
    amountBaseUnits: amount,
    route: { executable: true, priceImpactPct: order.priceImpact === undefined ? null : Math.abs(order.priceImpact).toFixed(6), outAmountBaseUnits: order.outAmount },
    spendableBaseUnits: balance?.spendable,
    frozenBaseUnits: balance?.frozen,
    minimumUsdcBaseUnits: invoiceReq?.minimumUsdcBaseUnits,
    transferFeeAccounted: !invoiceReq,
  });
  if (withRoute.status === "rejected") return rejected(withRoute.reasons);

  // 5. Persist. Expiry is the earlier of Jupiter's RFQ expiry and the product cap.
  const cap = nowOf(deps) + config.orderExpirySeconds * 1000;
  const expiresAt = new Date(valid.expireAtMs === null ? cap : Math.min(cap, valid.expireAtMs));
  const tokenTransferFee = transferFee
    ? {
        amountBaseUnits: transferFeeOf(amount, transferFee).toString(),
        bps: transferFee.bps,
        maximumFeeBaseUnits: transferFee.maximumFee.toString(),
        intendedNetBaseUnits: (intendedNet ?? amount - transferFeeOf(amount, transferFee)).toString(),
      }
    : undefined;
  const quote: QuoteBreakdown = {
    ...buildQuote(order, { taker: input.payer.wallet, ataExists, rentExemptLamports: rent }),
    ...(invoiceQuote ? { invoice: invoiceQuote } : {}),
    ...(tokenTransferFee ? { tokenTransferFee } : {}),
  };
  let payment: PaymentRow;
  try {
    payment = await store.createPayment({
    reference: newReference(),
    payer_user_id: input.payer.userId,
    payer_wallet_address: input.payer.wallet,
    recipient_user_id: input.recipient.userId,
    recipient_wallet_address: input.recipient.wallet,
    invoice_id: input.invoiceId ?? null,
    input_mint: input.inputMint,
    input_token_program: inputProgram,
    input_symbol: gate.market?.symbol ?? null,
    input_name: gate.market?.name ?? null,
    input_decimals: gate.inspection?.decimals ?? null,
    input_amount_base_units: amount.toString(),
    output_mint: config.usdcMint,
    output_token_program: config.usdcTokenProgram,
    jupiter_request_id: order.requestId,
    jupiter_router: order.router,
    recent_blockhash: valid.tx.recentBlockhash,
    last_valid_block_height: valid.lastValidBlockHeight,
    order_expires_at: expiresAt.toISOString(),
    order_transaction: order.transaction as string,
    quote,
    required_target_usdc_base_units: input.requirement?.targetUsdcBaseUnits.toString() ?? null,
    required_minimum_usdc_base_units: input.requirement?.minimumUsdcBaseUnits.toString() ?? null,
    });
  } catch (e) {
    if (e instanceof StoreError && e.code === "rejected") {
      return fail(409, "target_unavailable", "This invoice can no longer be paid.");
    }
    throw e;
  }
  return { ok: true, replayed: false, payment: toView(payment), transaction: order.transaction as string, requestId: order.requestId, quote, requirement };
}

// ---------------------------------------------------------------------------
// Execute
// ---------------------------------------------------------------------------

/** Codes where Jupiter did not send the transaction. Everything else is reconciled on chain. */
const NOT_SENT_CODES = new Set([-1, -2, -3, -1002, -1003, -2002]);

/** How the signed bytes reached the network. `execute_then_rpc` means /execute refused a wallet modified swap and the same bytes were sent once through RPC. */
type SubmissionPath = "rpc" | "execute" | "execute_then_rpc";

function sanitizeEvidence(outcome: ExecuteOutcome, path?: SubmissionPath): Record<string, unknown> {
  const extra = path ? { submissionPath: path } : {};
  if (outcome.kind === "rejected") return { ...extra, kind: "rejected", code: outcome.code, error: outcome.error?.slice(0, 200) ?? null };
  const r = outcome.response;
  return {
    ...extra,
    kind: outcome.kind,
    status: r.status,
    code: r.code,
    signature: r.signature ?? null,
    slot: r.slot ?? null,
    totalInputAmount: r.totalInputAmount ?? null,
    totalOutputAmount: r.totalOutputAmount ?? null,
    inputAmountResult: r.inputAmountResult ?? null,
    outputAmountResult: r.outputAmountResult ?? null,
    error: r.error?.slice(0, 200) ?? null,
  };
}

/** Where the wallet runs. Client supplied and untrusted: used only for diagnostics in logs, never for a decision. */
export const WALLET_PLATFORMS = ["extension", "in-app", "deeplink", "embedded"] as const;
export type WalletPlatform = (typeof WALLET_PLATFORMS)[number];

/** Flow label for logs: aggregator swap, direct transfer or JupiterZ, with guest and invoice markers. */
function flowOf(payment: { jupiter_router: string | null; invoice_id: string | null; payer_user_id: string | null }): string {
  const route = isDirectRouter(payment.jupiter_router) ? "direct" : payment.jupiter_router === "jupiterz" ? "jupiterz" : "swap";
  return [payment.payer_user_id === null ? "guest" : null, payment.invoice_id ? "invoice" : null, route].filter(Boolean).join("-");
}

/**
 * One log event for every refusal of a signed transaction. The wallet name and platform come from the client and are
 * diagnostics only. No keys, addresses, amounts or transaction data are logged.
 */
function logSigningRefusal(payment: { reference: string; jupiter_router: string | null; invoice_id: string | null; payer_user_id: string | null }, input: ExecuteInput, rule: string): void {
  logWarn("wallet_signing_refused", {
    reference: payment.reference,
    wallet: input.walletName?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, 60) || "unknown",
    platform: input.walletPlatform ?? "unknown",
    flow: flowOf(payment),
    rule,
  });
}

export interface ExecuteInput {
  /** Wallet display name and platform as the client reports them. Untrusted, diagnostics only. */
  walletName?: string;
  walletPlatform?: WalletPlatform;
  /** Null for a guest. Guest payments (no payer account) are authorized by the unguessable reference and the payer wallet signature. */
  userId: string | null;
  reference: string;
  requestId: string;
  /** Base64 signed transaction. Used for validation and forwarding only, never stored. */
  signedTransaction: string;
  idempotencyKey: string;
  /** Guest proof for a guest (userId null): the payer wallet the order was bound to. */
  guestWallet?: string;
}

/**
 * Sends the exact signed bytes through the server RPC. The node's answer is a hint, never proof: settlement only happens in
 * reconcile after finalized verification. Never builds or signs anything.
 */
async function broadcastSignedBytes(deps: PaymentDeps, ref: string, signedTransaction: string, signature: string | null, path: SubmissionPath): Promise<void> {
  const { store } = deps;
  const evidence = { submissionPath: path };
  try {
    const sent = await deps.rpc.sendTransaction(signedTransaction);
    if (signature && sent !== signature) {
      await store.transition(ref, ["submitted"], "requires_review", "signature_mismatch", { failureCode: "verification_signature_mismatch", evidence });
    } else {
      await store.transition(ref, ["submitted"], "confirming", "broadcast", { evidence });
    }
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    // The node may or may not have accepted it. The chain decides: reconcile checks the signature and blockhash validity.
    await store.transition(ref, ["submitted"], "confirming", "broadcast_ambiguous", { failureCode: "execute_ambiguous", evidence });
  }
}

export async function executePayment(deps: PaymentDeps, input: ExecuteInput): Promise<{ ok: true; payment: PaymentView } | Failure> {
  const { store, jupiter } = deps;
  const payment = await store.get(input.reference);
  // Credentials must match the payment: the payer account, or for a guest payment the guest proof (payer wallet).
  // Anything else gets the same 404 as a payment that does not exist.
  const matches =
    !!payment &&
    (input.userId !== null
      ? payment.payer_user_id === input.userId
      : payment.payer_user_id === null && input.guestWallet !== undefined && input.guestWallet === payment.payer_wallet_address);
  if (!payment || !matches) return fail(404, "not_found", "Payment not found.");

  const scope = `payment-execute:${input.reference}`;
  const hash = sha256(JSON.stringify([input.requestId, sha256(input.signedTransaction)]));
  const claim = await store.claimIdempotency(scope, input.idempotencyKey, hash);
  if (!claim.created) {
    if (claim.requestHash !== hash) return fail(422, "idempotency_conflict", "This key was already used for a different request.");
    return { ok: true, payment: toView((await store.get(input.reference)) ?? payment) };
  }
  const release = () => store.releaseIdempotency(scope, input.idempotencyKey);

  if (payment.payment_status !== "awaiting_signature") {
    await release();
    return fail(409, "not_awaiting_signature", "This payment is no longer waiting for a signature.");
  }
  if (!payment.jupiter_request_id || payment.jupiter_request_id !== input.requestId || !payment.order_transaction) {
    await release();
    logSigningRefusal(payment, input, "request_id");
    logWarn("execute_order_binding", { check: "request_id", reference: payment.reference, router: payment.jupiter_router ?? "none", hasRequestId: !!payment.jupiter_request_id, hasOrderTransaction: !!payment.order_transaction });
    return fail(422, "order_binding", ORDER_UPDATED_MESSAGE);
  }
  if (isExpired(deps, payment)) {
    await store.transition(payment.reference, ["awaiting_signature"], "expired", "order_expired", { failureCode: "order_expired" });
    await release();
    return fail(410, "order_expired", "The order expired. Start again for a fresh quote.");
  }

  // Final revalidation before anything is sent: an invoice swap must still be a quote that meets the minimum.
  // The invoice itself (status, expiry, recipient snapshot) is re-checked atomically by record_submission below.
  if (!isDirectRouter(payment.jupiter_router) && payment.invoice_id) {
    const needed = payment.required_minimum_usdc_base_units ? BigInt(payment.required_minimum_usdc_base_units) : null;
    // The worst case within the slippage limit must still meet the minimum. A quote without that figure is refused.
    const worst = (payment.quote as QuoteBreakdown | null)?.invoice?.worstCaseUsdcBaseUnits;
    if (needed === null || worst === undefined || BigInt(worst) < needed) {
      await store.transition(payment.reference, ["awaiting_signature"], "failed", "order_insufficient", { failureCode: "order_insufficient" });
      await release();
      return fail(409, "order_insufficient", failureText("order_insufficient") ?? "This quote cannot be paid.");
    }
  }

  // The signed transaction must be exactly the transaction the server ordered, signed by the payer. The one exception is
  // read-only Lighthouse assertions a wallet appended (D-44 direct transfers, D-45 aggregator swaps).
  let signature: string | null;
  let walletAdded: string[] | null = null;
  try {
    const signed = parseTransaction(input.signedTransaction);
    const ordered = parseTransaction(payment.order_transaction);
    // Lookup tables are read through the server's own RPC (never from the client), once per table for this request.
    const compared = await compareOrderedMessageWithTables(ordered.messageBytes, signed.messageBytes, (a) => deps.rpc.getAddressLookupTable(a));
    const direct = isDirectRouter(payment.jupiter_router);
    const router = payment.jupiter_router ?? "none";
    // JupiterZ: the market maker signed the original message, so a modified message can never land. Refuse it clearly.
    if (compared.kind === "wallet_additions" && !direct && router === "jupiterz") {
      await release();
      noteJupiterzRefused(payment.payer_wallet_address, nowOf(deps));
      logWarn("execute_wallet_additions_refused", { reference: payment.reference, router, added: compared.added.join(","), reason: "rfq_market_maker_signed" });
      logSigningRefusal(payment, input, "rfq_market_maker_signed");
      return fail(422, "order_binding", WALLET_CHECKS_ROUTE_MESSAGE);
    }
    // A modified swap is sent as is, so every signature must already be present (RPC cannot add one).
    const fullySigned = signed.signatures.every(isPresentSignature);
    const modifiedOk = compared.kind === "wallet_additions" && (direct || fullySigned);
    const messageOk = compared.kind === "same" || modifiedOk;
    const signerOk = signedBy(signed, payment.payer_wallet_address);
    if (!messageOk || !signerOk) {
      await release();
      logWarn("execute_order_binding", {
        check: !messageOk ? "message_bytes" : "signer_missing",
        reference: payment.reference,
        router,
        diff: compared.kind === "different" ? compared.summary : compared.kind === "wallet_additions" ? "wallet additions on a transaction that is not fully signed" : "same",
      });
      logSigningRefusal(payment, input, !signerOk && messageOk ? "signer_missing" : compared.kind === "different" ? compared.rule : "additions_not_fully_signed");
      return fail(422, "order_binding", WALLET_CHANGED_MESSAGE);
    }
    if (compared.kind === "wallet_additions") walletAdded = compared.added;
    signature = knownSignature(signed);
  } catch (e) {
    await release();
    if (e instanceof TxParseError) {
      logSigningRefusal(payment, input, "unparseable");
      return fail(400, "invalid_transaction", "The signed transaction is not valid, so Paydeck did not send it. Nothing was charged.");
    }
    throw e;
  }
  const logAccepted = (path: SubmissionPath) => {
    if (walletAdded) logInfo("execute_wallet_additions_accepted", { reference: payment.reference, router: payment.jupiter_router ?? "none", added: walletAdded.join(",") || "repack_only", submissionPath: path });
  };

  // Record the submission (and signature when known) before talking to Jupiter, so a timeout can be reconciled.
  let submitted;
  try {
    submitted = await store.recordSubmission(payment.reference, signature, { router: payment.jupiter_router });
  } catch (e) {
    await release();
    if (e instanceof StoreError && e.code === "unique_violation") return fail(409, "signature_in_use", "This transaction was already used.");
    throw e;
  }
  if (submitted?.blocked) {
    // Another attempt holds the invoice, or it expired or was cancelled. Nothing was sent to Jupiter.
    await store.transition(payment.reference, ["awaiting_signature"], "failed", "order_blocked", { failureCode: "order_blocked", meta: { reason: submitted.blocked } });
    await release();
    return fail(409, "target_unavailable", failureText("order_blocked") ?? "This payment can no longer be submitted.");
  }
  if (!submitted || !submitted.applied) return { ok: true, payment: toView(submitted?.payment ?? payment) };
  await store.completeIdempotency(scope, input.idempotencyKey, payment.reference);

  const ref = payment.reference;
  if (isDirectRouter(payment.jupiter_router)) {
    // Direct USDC transfer: broadcast through RPC. The node's answer is a hint, never proof. Settlement
    // only happens in reconcile after independent finalized verification, exactly as for swaps.
    logAccepted("rpc");
    await broadcastSignedBytes(deps, ref, input.signedTransaction, signature, "rpc");
    const settledDirect = await runReconcileAttempt(deps, ref, "immediate");
    return settledDirect.payment ? { ok: true, payment: settledDirect.payment } : { ok: true, payment: toView((await store.get(ref)) ?? payment) };
  }

  let outcome: ExecuteOutcome | null = null;
  try {
    outcome = await jupiter.execute({ signedTransaction: input.signedTransaction, requestId: input.requestId });
  } catch (e) {
    if (!(e instanceof JupiterError)) throw e;
  }

  const notSent = !!outcome && (outcome.kind === "rejected" || (outcome.kind === "failed" && NOT_SENT_CODES.has(outcome.response.code)));
  if (walletAdded && notSent) {
    // Jupiter documents /execute for the transaction it ordered, so it may refuse a message with wallet added checks. It
    // did not send anything, so the identical signed bytes go through the server RPC exactly once. Same transaction, same
    // signature: not a second payment. A failure here is ambiguous and left to reconcile. Nothing is rebuilt or re-signed.
    logAccepted("execute_then_rpc");
    logWarn("execute_refused_modified_swap", { reference: ref, router: payment.jupiter_router ?? "none", code: outcome?.kind === "rejected" ? outcome.code : outcome?.kind === "failed" ? outcome.response.code : null });
    await broadcastSignedBytes(deps, ref, input.signedTransaction, signature, "execute_then_rpc");
  } else if (!outcome) {
    logAccepted("execute");
    await store.transition(ref, ["submitted"], "confirming", "execute_ambiguous", { failureCode: "execute_ambiguous", evidence: walletAdded ? { submissionPath: "execute" } : undefined });
  } else if (notSent) {
    await store.transition(ref, ["submitted"], "failed", "execute_rejected", {
      failureCode: "jupiter_rejected",
      evidence: sanitizeEvidence(outcome),
    });
  } else if (outcome.kind === "rejected") {
    throw new Error("unreachable: a rejected outcome is handled above");
  } else {
    logAccepted("execute");
    const reported = outcome.response.signature;
    if (reported && signature && reported !== signature) {
      await store.transition(ref, ["submitted"], "requires_review", "signature_mismatch", {
        failureCode: "verification_signature_mismatch",
        evidence: sanitizeEvidence(outcome),
      });
    } else {
      if (reported && !signature) {
        try {
          await store.attachSignature(ref, reported, { source: "execute" });
        } catch (e) {
          if (!(e instanceof StoreError && e.code === "unique_violation")) throw e;
          await store.transition(ref, ["submitted"], "requires_review", "signature_conflict", { failureCode: "verification_signature_conflict" });
          return { ok: true, payment: toView((await store.get(ref)) ?? payment) };
        }
      }
      // Jupiter's word is evidence only. Settlement happens in reconcile after finalized verification.
      await store.transition(ref, ["submitted"], "confirming", outcome.kind === "success" ? "execute_success" : "execute_failed_ambiguous", {
        evidence: sanitizeEvidence(outcome, walletAdded ? "execute" : undefined),
        failureCode: outcome.kind === "success" ? undefined : "execute_ambiguous",
      });
    }
  }
  // Primary path: verify immediately, using the same shared verifier the scheduled backup uses.
  // The signature and execute evidence are already persisted above, so nothing is lost if this
  // attempt cannot finish: the persisted retry schedule picks the payment up.
  const settled = await runReconcileAttempt(deps, ref, "immediate");
  return settled.payment ? { ok: true, payment: settled.payment } : { ok: true, payment: toView((await store.get(ref)) ?? payment) };
}

// ---------------------------------------------------------------------------
// Reconciliation and independent verification
// ---------------------------------------------------------------------------

export type ReconcileResult =
  | {
      ok: true;
      payment: PaymentView;
      settled?: boolean;
      verificationUnavailable?: boolean;
      /** Set when the payment is still unresolved for a temporary reason, so a later attempt can succeed. */
      temporary?: TemporaryReason;
    }
  | Failure;

/** Safe to call repeatedly. Reads chain state and applies at most one state change per call. */
export async function reconcilePayment(deps: PaymentDeps, reference: string): Promise<ReconcileResult> {
  const { store, rpc, config } = deps;
  const p = await store.get(reference);
  if (!p) return fail(404, "not_found", "Payment not found.");
  const view = async () => toView((await store.get(reference)) ?? p);

  if (p.payment_status === "initiated" || p.payment_status === "awaiting_signature") {
    if (isExpired(deps, p)) {
      await store.transition(reference, ["initiated", "awaiting_signature"], "expired", "order_expired", { failureCode: "order_expired" });
    }
    return { ok: true, payment: await view() };
  }
  if (!IN_FLIGHT_STATUSES.includes(p.payment_status)) return { ok: true, payment: toView(p) };

  try {
    let signature = p.transaction_signature;
    if (!signature && p.recent_blockhash) {
      signature = await locateSignatureByBlockhash(rpc, p.payer_wallet_address, p.recent_blockhash);
      if (signature) {
        try {
          await store.attachSignature(reference, signature, { source: "chain_lookup" });
        } catch (e) {
          if (e instanceof StoreError && e.code === "unique_violation") {
            await markReview(deps, p, "verification_signature_conflict");
            return { ok: true, payment: await view() };
          }
          throw e;
        }
      }
    }

    if (!signature) {
      if (p.recent_blockhash && !(await rpc.isBlockhashValid(p.recent_blockhash))) {
        // Re-check after the validity read so a transaction that landed just before expiry is not missed.
        const late = await locateSignatureByBlockhash(rpc, p.payer_wallet_address, p.recent_blockhash);
        if (!late) {
          await store.transition(reference, ["submitted", "confirming", "requires_review"], "failed", "not_landed", { failureCode: "not_landed" });
          return { ok: true, payment: await view() };
        }
      } else if (p.payment_status === "submitted") {
        await store.transition(reference, ["submitted"], "confirming", "awaiting_chain", {});
      }
      return { ok: true, payment: await view(), temporary: "no_signature" };
    }

    // Send as is: the token and program stored with the order stand in for USDC, and the exact amount the recipient must get comes from the quote.
    const sendAsIsQuote = p.jupiter_router === DIRECT_TOKEN_ROUTER ? (p.quote as QuoteBreakdown | null)?.sendAsIs : undefined;
    if (p.jupiter_router === DIRECT_TOKEN_ROUTER && !sendAsIsQuote) {
      await markReview(deps, p, "verification_insufficient_missing_instructions");
      return { ok: true, payment: await view() };
    }
    const expectation: VerificationExpectation = {
      signature,
      payerWallet: p.payer_wallet_address,
      recipientWallet: p.recipient_wallet_address,
      usdcMint: sendAsIsQuote ? p.output_mint : config.usdcMint,
      usdcTokenProgram: sendAsIsQuote ? p.output_token_program : config.usdcTokenProgram,
      ...(sendAsIsQuote
        ? { sendAsIs: { native: sendAsIsQuote.native, receivedBaseUnits: BigInt(sendAsIsQuote.receivedBaseUnits), exactReceived: !sendAsIsQuote.hasTransferFee } }
        : {}),
      inputMint: p.input_mint,
      // The order's authorized input. The verified swap input may never exceed it.
      inputAmountBaseUnits: BigInt(p.input_amount_base_units ?? "0"),
      recentBlockhash: p.recent_blockhash,
    };
    let result = await verifyFinalizedPayment(rpc, expectation);

    if (result.kind === "not_found" && p.recent_blockhash && !(await rpc.isBlockhashValid(p.recent_blockhash))) {
      result = await verifyFinalizedPayment(rpc, expectation);
      if (result.kind === "not_found") {
        await store.transition(reference, ["submitted", "confirming", "requires_review"], "failed", "not_landed", { failureCode: "not_landed" });
        return { ok: true, payment: await view() };
      }
    }

    switch (result.kind) {
      case "verified": {
        // The amount is the USDC the backend measured on chain. Evidence is stored with the settlement.
        const s = await store.settle(reference, result.actualUsdcBaseUnits, {
          signature,
          input_spent: result.inputSpentBaseUnits.toString(),
          evidence: result.evidence,
        });
        return { ok: true, payment: await view(), settled: s?.outcome === "settled" || s?.outcome === "already_settled" };
      }
      case "failed_onchain":
        await store.transition(reference, ["submitted", "confirming", "requires_review"], "failed", "onchain_failure", { failureCode: "onchain_failure" });
        break;
      case "mismatch":
        await markReview(deps, p, `verification_${result.reason}`, true);
        break;
      case "insufficient_evidence":
        // Not enough on-chain evidence to prove the payer side. Never Paid: a person must review it.
        await markReview(deps, p, `verification_insufficient_${result.reason}`);
        break;
      case "pending":
      case "not_found":
        if (p.payment_status === "submitted") await store.transition(reference, ["submitted"], "confirming", "awaiting_finality", {});
        return { ok: true, payment: await view(), temporary: result.kind === "pending" ? "not_finalized" : "not_found" };
    }
    return { ok: true, payment: await view() };
  } catch (e) {
    if (e instanceof RpcError) return { ok: true, payment: await view(), verificationUnavailable: true, temporary: "rpc_error" };
    throw e;
  }
}

async function markReview(deps: PaymentDeps, p: PaymentRow, code: string, mismatch = false) {
  if (p.payment_status === "requires_review" && p.failure_code === code) return;
  await deps.store.transition(p.reference, ["submitted", "confirming", "requires_review"], "requires_review", "needs_review", {
    failureCode: code,
    verification: mismatch ? "mismatch" : undefined,
  });
}

// ---------------------------------------------------------------------------
// Persisted retries
// ---------------------------------------------------------------------------

export interface AttemptReport {
  /** False when nothing ran: not found, not eligible, leased by another worker, or not yet due. */
  ran: boolean;
  skipped?: "not_found" | "not_eligible" | "leased" | "not_due";
  attemptNo?: number;
  result?: "resolved" | "retry" | "review";
  outcome?: string;
  payment?: PaymentView;
}

/**
 * One persisted reconciliation attempt. The claim is atomic in SQL, so a duplicate scheduler run, a
 * concurrent poll or a second instance gets `ran: false` instead of repeating the work. Every
 * attempt is logged with its outcome. Temporary conditions (not found, not finalized, RPC errors)
 * schedule `next_retry_at` with capped exponential backoff. Permanent verification problems, and
 * running out of attempts, move the payment to Requires Review. Never creates a payment and never
 * trusts a client status: the outcome comes from reconcilePayment, which reads the chain.
 */
export async function runReconcileAttempt(deps: PaymentDeps, reference: string, source: AttemptTrigger): Promise<AttemptReport> {
  const { store } = deps;
  const claim = await store.claimReconcile(reference, RECONCILE_LEASE_SECONDS);
  if (!claim.claimed) {
    return { ran: false, skipped: claim.reason, payment: claim.payment ? toView(claim.payment) : undefined };
  }
  const attemptNo = claim.attempt_no;
  let outcome: string;
  let result: "resolved" | "retry" | "review";
  let detail: Record<string, unknown> = {};
  try {
    const r = await reconcilePayment(deps, reference);
    const after = r.ok ? await store.get(reference) : null;
    const status = after?.payment_status;
    if (!r.ok) {
      outcome = "not_found";
      result = "resolved";
    } else if (status === "confirmed") {
      outcome = "settled";
      result = "resolved";
    } else if (status === "failed" || status === "expired") {
      outcome = after?.failure_code ?? status;
      result = "resolved";
    } else if (status === "requires_review") {
      // A permanent verification problem: retrying cannot change the evidence.
      outcome = after?.failure_code ?? "needs_review";
      result = "review";
    } else {
      outcome = r.temporary ?? "not_finalized";
      result = "retry";
    }
  } catch (e) {
    // Unexpected error (database, bug). Treated as temporary so the persisted schedule retries it.
    outcome = "internal_error";
    result = "retry";
    detail = { error: e instanceof Error ? e.name : "unknown" };
    logError("reconcile_attempt_failed", { reference, attempt: attemptNo });
  }

  let delay: number | null = null;
  if (result === "retry") {
    if (attemptNo >= MAX_RECONCILE_ATTEMPTS) {
      // Retry limit reached with the payment still unresolved. A person must review it.
      await store.transition(reference, ["submitted", "confirming"], "requires_review", "retries_exhausted", {
        failureCode: "reconcile_exhausted",
        meta: { attempts: attemptNo, last: outcome },
      });
      detail = { ...detail, exhausted: true, last: outcome };
      outcome = "retries_exhausted";
      result = "review";
    } else {
      delay = backoffSeconds(attemptNo);
    }
  }
  const row = await store.finishReconcile(reference, attemptNo, source, result, outcome, delay, detail);
  return { ran: true, attemptNo, result, outcome, payment: row ? toView(row) : undefined };
}

/**
 * Processes due reconciliations, bounded by `limit`. Used by the scheduled backup and by
 * opportunistic processing on backend activity. Also expires unsigned orders that ran out of time.
 */
export async function processDueReconciliations(
  deps: PaymentDeps,
  opts: { limit: number; source: Extract<AttemptTrigger, "scheduled" | "opportunistic"> },
) {
  const expired = opts.source === "scheduled" ? await deps.store.listExpiredUnsigned(opts.limit) : [];
  for (const r of expired) {
    try {
      await reconcilePayment(deps, r.reference);
    } catch {
      logError("reconcile_failed", { reference: r.reference });
    }
  }
  const due = await deps.store.listDueReconciliations(opts.limit);
  const tally = { found: due.length, ran: 0, skipped: 0, resolved: 0, retry: 0, review: 0, expiredUnsigned: expired.length };
  for (const r of due) {
    try {
      const a = await runReconcileAttempt(deps, r.reference, opts.source);
      if (!a.ran) tally.skipped += 1;
      else {
        tally.ran += 1;
        if (a.result) tally[a.result] += 1;
      }
    } catch {
      logError("reconcile_failed", { reference: r.reference });
    }
  }
  return tally;
}

/** Reconciles stale payments. Used by the protected sweep endpoint and by any scheduler the operator configures. */
export async function reconcileStale(deps: PaymentDeps, opts: { idleSeconds: number; limit: number }) {
  const rows = await deps.store.listReconcilable(opts.idleSeconds, opts.limit);
  let processed = 0;
  for (const r of rows) {
    try {
      await reconcilePayment(deps, r.reference);
      processed += 1;
    } catch {
      logError("reconcile_failed", { reference: r.reference });
    }
  }
  return { found: rows.length, processed };
}
