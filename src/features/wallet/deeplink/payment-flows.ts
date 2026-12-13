/**
 * Pay and refund steps of the wallet deeplink flow. Pure: the HTTP poster, flow store and origin are parameters.
 *
 * Pay: connect, then the SAME order endpoint the Wallet Standard path uses, then a signTransaction deeplink. On
 * return the signed transaction goes to the SAME /api/payments/execute endpoint. Refund: connect, then the same
 * /api/refunds endpoint, assertRefundSigner, then a signAndSendTransaction deeplink (only wallets with
 * deeplink.supportsSignAndSend). On return the signature goes to the same /api/refunds/<ref>/verify endpoint.
 *
 * There is no client broadcast path and no server relay or signing. The server still binds the order to the payer,
 * verifies the signed transaction against the order and verifies refunds on chain. Nothing here is trusted by the
 * server. Implemented per the wallet docs, untested on a real device.
 */
import bs58 from "bs58";
import { executeFailure } from "@/lib/payments/execute-failure";
import { deeplinkSigningContext } from "../signing-context";
import { SUPPORTED_WALLETS, type SupportedWallet } from "@/features/wallet/supported-wallets";
import { assertRefundSigner, mapWalletError } from "@/lib/wallet/refund-capability";
import { buildSignAndSendUrl, buildSignTransactionUrl, deriveSharedSecret } from "./protocol";
import { buildRedirectLink, isSafeRelativePath } from "./redirect";
import type { FlowRecord, FlowStore } from "./flow-store";
import type { CompleteResult, ReturnOutcome } from "./return-handler";

/**
 * ASSUMPTION, not a wallet documented limit and not verified on a device: the longest deeplink URL (characters) Paydeck
 * will hand to a wallet app. Browsers and Android intent handling accept far more, but no wallet documents a maximum,
 * and a link that is silently truncated or dropped would leave the user stuck in the wallet. 4096 sits below limits that
 * proxies and some in-app handlers apply and above a typical USDC transfer (about 600 characters) and a simple swap.
 * A larger link is never sent: the user gets the open-in-app message instead. Tune it after real device testing.
 */
export const MAX_DEEPLINK_URL_LENGTH = 4096;

export const PAY_MESSAGES = {
  tooLong: (wallet: string) =>
    `This transaction is too large for a ${wallet} app link. Nothing was sent. Open Paydeck inside the ${wallet} app instead and pay there.`,
  orderFailed: "Could not get a quote.",
  wrongPayer: "Connect the wallet linked to your Paydeck account to pay.",
  noTransaction: "The order did not include a transaction to sign. Nothing was sent.",
  badTransaction: "The wallet response could not be verified. Nothing was sent. Start again.",
  submitFailed: "The payment could not be submitted.",
  phantomRefund: (wallet: string) =>
    `${wallet}'s app link cannot send-and-sign a transaction, which Paydeck needs for refunds. Nothing was sent. Open Paydeck inside the ${wallet} app to refund from there, or use Solflare or Backpack.`,
  refundFailed: "The refund was not sent.",
} as const;

/** Refund by deeplink needs signAndSendTransaction: Solflare and Backpack only. Phantom stays unsupported. */
export function deeplinkRefundCapability(walletId: string): { status: "supported" } | { status: "unsupported"; message: string } {
  const w = SUPPORTED_WALLETS.find((s) => s.id === walletId);
  if (w?.deeplink?.supportsSignAndSend) return { status: "supported" };
  return { status: "unsupported", message: PAY_MESSAGES.phantomRefund(w?.displayName ?? "This wallet") };
}

/** True when a deeplink URL is short enough to hand to a wallet app. */
export function urlWithinLimit(url: string, max: number = MAX_DEEPLINK_URL_LENGTH): boolean {
  return url.length <= max;
}

/** Server transactions are base64, deeplinks use base58. Throws on malformed input. */
export function base64ToTransactionBytes(base64: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("Invalid base64 transaction");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Signed transaction returned by the wallet (base58) to the base64 the execute endpoint expects. */
export function base58ToBase64Transaction(base58: string): string {
  return bytesToBase64(bs58.decode(base58));
}

export function base64ToBase58Transaction(base64: string): string {
  return bs58.encode(base64ToTransactionBytes(base64));
}

export type PostAny = (path: string, body: unknown) => Promise<{ ok: boolean; data: Record<string, unknown> }>;

export type PrepareTxResult =
  | { kind: "ready"; url: string; walletName: string; summary: string }
  | { kind: "too-long"; message: string }
  | { kind: "error"; message: string };

function walletFor(flow: FlowRecord): SupportedWallet | null {
  const w = SUPPORTED_WALLETS.find((s) => s.id === flow.walletId);
  return w?.deeplink ? w : null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const REFERENCE_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Context a caller stores when starting a pay flow. The order is created after connect, once the payer is known. */
export interface PayContext {
  orderUrl: string;
  target: Record<string, string>;
  guest: boolean;
  inputMint: string;
  /** Absent for an invoice: the server calculates the input from the invoice. */
  inputAmountBaseUnits?: string;
  /** What the recipient gets for a token other than USDC. Absent keeps the swap to USDC. */
  recipientGets?: "send_as_is" | "convert_usdc";
  /** Solana Pay transfer request extras. The server validates them again. */
  references?: string[];
  memo?: string;
}

/** Context a caller stores when starting a refund flow. */
export interface RefundContext {
  paymentReference: string;
  full?: true;
  amount?: string;
}

function payContext(ctx: Record<string, unknown>): PayContext | null {
  const { orderUrl, target, guest, inputMint, inputAmountBaseUnits, recipientGets, references, memo } = ctx;
  if (typeof orderUrl !== "string" || !orderUrl.startsWith("/api/") || !isSafeRelativePath(orderUrl)) return null;
  if (typeof target !== "object" || target === null || Array.isArray(target)) return null;
  if (!Object.values(target).every((v) => typeof v === "string")) return null;
  if (typeof guest !== "boolean" || typeof inputMint !== "string") return null;
  if (inputAmountBaseUnits !== undefined && typeof inputAmountBaseUnits !== "string") return null;
  if (recipientGets !== undefined && recipientGets !== "send_as_is" && recipientGets !== "convert_usdc") return null;
  if (references !== undefined && (!Array.isArray(references) || !references.every((r) => typeof r === "string"))) return null;
  if (memo !== undefined && typeof memo !== "string") return null;
  return { orderUrl, target: target as Record<string, string>, guest, inputMint, inputAmountBaseUnits, recipientGets, references: references as string[] | undefined, memo: memo as string | undefined };
}

/**
 * Pay, after connect: create the order with the existing endpoint (guest: payerWallet is the connected address;
 * account checkout: the server's payer must equal it), then build the signTransaction deeplink. The caller shows a
 * button and navigates only from a user tap.
 */
export async function preparePayment(input: {
  outcome: Extract<ReturnOutcome, { kind: "connected" }>;
  store: FlowStore;
  post: PostAny;
  origin: string;
  nodeEnv?: string;
  maxUrlLength?: number;
  uuid?: () => string;
}): Promise<PrepareTxResult> {
  const { outcome, store, post, origin } = input;
  const { flow } = outcome;
  const wallet = walletFor(flow);
  const ctx = payContext(flow.context);
  if (flow.purpose !== "pay" || !wallet?.deeplink || !ctx) return { kind: "error", message: PAY_MESSAGES.badTransaction };
  const uuid = input.uuid ?? (() => globalThis.crypto.randomUUID());

  const res = await post(ctx.orderUrl, {
    ...ctx.target,
    ...(ctx.guest ? { payerWallet: outcome.address } : { signingWallet: flow.walletId }),
    inputMint: ctx.inputMint,
    ...(ctx.inputAmountBaseUnits === undefined ? {} : { inputAmountBaseUnits: ctx.inputAmountBaseUnits }),
    ...(ctx.recipientGets === undefined ? {} : { recipientGets: ctx.recipientGets }),
    ...(ctx.references === undefined ? {} : { references: ctx.references }),
    ...(ctx.memo === undefined ? {} : { memo: ctx.memo }),
    idempotencyKey: uuid(),
  });
  if (!res.ok) {
    const reasons = res.data.reasons as { message?: unknown }[] | undefined;
    return { kind: "error", message: str(reasons?.[0]?.message) ?? str(res.data.message) ?? PAY_MESSAGES.orderFailed };
  }
  const payment = res.data.payment as { reference?: unknown } | undefined;
  const reference = str(payment?.reference);
  const transaction = str(res.data.transaction);
  const requestId = str(res.data.requestId);
  const payerWallet = str(res.data.payerWallet);
  // The signer must be the payer the server bound the order to. Checked before any deeplink exists.
  if (payerWallet !== outcome.address) return { kind: "error", message: PAY_MESSAGES.wrongPayer };
  if (!reference || !REFERENCE_RE.test(reference) || !transaction || !requestId) return { kind: "error", message: PAY_MESSAGES.noTransaction };

  let bytes: Uint8Array;
  try {
    bytes = base64ToTransactionBytes(transaction);
  } catch {
    return { kind: "error", message: PAY_MESSAGES.noTransaction };
  }

  const shared = deriveSharedSecret(outcome.walletEncryptionKey, flow.dappSecretKey);
  if (!shared) return { kind: "error", message: PAY_MESSAGES.badTransaction };
  const next = store.rotateStep(
    { ...flow, expectedAddress: outcome.address },
    {
      step: "sign-transaction",
      walletEncryptionKey: outcome.walletEncryptionKey,
      walletPublicKey: outcome.address,
      session: outcome.session,
      context: { reference, requestId, executeKey: uuid(), ...(ctx.guest ? { guestWallet: outcome.address } : {}) },
    },
  );
  let url: string;
  try {
    url = buildSignTransactionUrl({
      wallet: wallet.deeplink,
      dappPublicKey: next.dappPublicKey,
      redirectLink: buildRedirectLink(origin, next.flowId, input.nodeEnv),
      pageOrigin: origin,
      nodeEnv: input.nodeEnv,
      sharedSecret: shared,
      session: outcome.session,
      transaction: bytes,
    });
  } catch {
    store.take(next.flowId);
    return { kind: "error", message: PAY_MESSAGES.badTransaction };
  }
  if (!urlWithinLimit(url, input.maxUrlLength)) {
    store.take(next.flowId);
    return { kind: "too-long", message: PAY_MESSAGES.tooLong(wallet.displayName) };
  }
  return { kind: "ready", url, walletName: wallet.displayName, summary: "Your wallet is connected. Approve the payment in your wallet. Nothing is sent until you approve." };
}

function refundContext(ctx: Record<string, unknown>): RefundContext | null {
  const { paymentReference, full, amount } = ctx;
  if (typeof paymentReference !== "string" || !REFERENCE_RE.test(paymentReference)) return null;
  if (full === true) return { paymentReference, full: true };
  if (typeof amount === "string" && amount.length > 0 && amount.length < 32) return { paymentReference, amount };
  return null;
}

/**
 * Refund, after connect: only wallets with deeplink.supportsSignAndSend. Create the refund with the existing
 * endpoint, assertRefundSigner (connected address equals the merchant wallet the server bound), then build the
 * signAndSendTransaction deeplink. A signer mismatch stops here, before any deeplink exists.
 */
export async function prepareRefund(input: {
  outcome: Extract<ReturnOutcome, { kind: "connected" }>;
  store: FlowStore;
  post: PostAny;
  origin: string;
  nodeEnv?: string;
  maxUrlLength?: number;
}): Promise<PrepareTxResult> {
  const { outcome, store, post, origin } = input;
  const { flow } = outcome;
  const wallet = walletFor(flow);
  const ctx = refundContext(flow.context);
  if (flow.purpose !== "refund" || !wallet?.deeplink || !ctx) return { kind: "error", message: PAY_MESSAGES.refundFailed };
  if (!wallet.deeplink.supportsSignAndSend) return { kind: "error", message: PAY_MESSAGES.phantomRefund(wallet.displayName) };

  const created = await post("/api/refunds", { paymentReference: ctx.paymentReference, ...(ctx.full ? { full: true } : { amount: ctx.amount }) });
  if (!created.ok) return { kind: "error", message: str(created.data.message) ?? "Could not start the refund." };
  const refund = created.data.refund as { reference?: unknown } | undefined;
  const refundReference = str(refund?.reference);
  const transaction = str(created.data.transaction);
  const signerWallet = str(created.data.signerWallet);
  if (!refundReference || !REFERENCE_RE.test(refundReference) || !transaction || !signerWallet) return { kind: "error", message: PAY_MESSAGES.refundFailed };
  try {
    assertRefundSigner(outcome.address, signerWallet);
  } catch (e) {
    return { kind: "error", message: mapWalletError(e).message };
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToTransactionBytes(transaction);
  } catch {
    return { kind: "error", message: PAY_MESSAGES.refundFailed };
  }
  const shared = deriveSharedSecret(outcome.walletEncryptionKey, flow.dappSecretKey);
  if (!shared) return { kind: "error", message: PAY_MESSAGES.badTransaction };
  const next = store.rotateStep(
    { ...flow, expectedAddress: outcome.address },
    {
      step: "sign-send",
      walletEncryptionKey: outcome.walletEncryptionKey,
      walletPublicKey: outcome.address,
      session: outcome.session,
      context: { refundReference },
    },
  );
  let url: string;
  try {
    url = buildSignAndSendUrl({
      wallet: wallet.deeplink,
      dappPublicKey: next.dappPublicKey,
      redirectLink: buildRedirectLink(origin, next.flowId, input.nodeEnv),
      pageOrigin: origin,
      nodeEnv: input.nodeEnv,
      sharedSecret: shared,
      session: outcome.session,
      transaction: bytes,
    });
  } catch {
    store.take(next.flowId);
    return { kind: "error", message: PAY_MESSAGES.refundFailed };
  }
  if (!urlWithinLimit(url, input.maxUrlLength)) {
    store.take(next.flowId);
    return { kind: "too-long", message: PAY_MESSAGES.tooLong(wallet.displayName) };
  }
  return { kind: "ready", url, walletName: wallet.displayName, summary: "Your wallet is connected. Approve the refund in your wallet. It signs and sends the transfer." };
}

export type CompleteTxResult = CompleteResult & { pollPath?: string };

/** After signTransaction: post the signed transaction to the same execute endpoint the Wallet Standard path uses. */
export async function completePayment(input: {
  outcome: Extract<ReturnOutcome, { kind: "signed-transaction" }>;
  post: PostAny;
}): Promise<CompleteTxResult> {
  const { flow, transaction } = input.outcome;
  const returnPath = isSafeRelativePath(flow.returnPath) ? flow.returnPath : "/";
  const fail = (message: string): CompleteTxResult => ({ kind: "error", message, returnPath });
  const { reference, requestId, executeKey, guestWallet } = flow.context as Record<string, unknown>;
  if (typeof reference !== "string" || !REFERENCE_RE.test(reference) || typeof requestId !== "string" || typeof executeKey !== "string") return fail(PAY_MESSAGES.badTransaction);
  let signedTransaction: string;
  try {
    signedTransaction = base58ToBase64Transaction(transaction);
  } catch {
    return fail(PAY_MESSAGES.badTransaction);
  }
  const res = await input.post("/api/payments/execute", {
    ...deeplinkSigningContext(flow.walletId),
    reference,
    requestId,
    signedTransaction,
    idempotencyKey: executeKey,
    ...(typeof guestWallet === "string" ? { guestWallet } : {}),
  });
  if (!res.ok) return fail(executeFailure({ data: res.data }, PAY_MESSAGES.submitFailed).message);
  return { kind: "done", returnPath, notice: "Payment submitted. Waiting for confirmation on Solana.", pollPath: `/api/payments/${reference}/reconcile` };
}

/** After signAndSendTransaction: post the signature to the same verify endpoint. The server verifies the transfer itself. */
export async function completeRefund(input: {
  outcome: Extract<ReturnOutcome, { kind: "sent" }>;
  post: PostAny;
}): Promise<CompleteTxResult> {
  const { flow, signature } = input.outcome;
  const returnPath = isSafeRelativePath(flow.returnPath) ? flow.returnPath : "/app";
  const fail = (message: string): CompleteTxResult => ({ kind: "error", message, returnPath });
  const { refundReference } = flow.context as Record<string, unknown>;
  if (typeof refundReference !== "string" || !REFERENCE_RE.test(refundReference)) return fail(PAY_MESSAGES.refundFailed);
  const res = await input.post(`/api/refunds/${refundReference}/verify`, { signature });
  if (!res.ok) return fail(str(res.data.message) ?? "The refund could not be verified yet.");
  return { kind: "done", returnPath, notice: "Refund sent. Paydeck is verifying it on Solana. Open the payment page again to see its status." };
}
