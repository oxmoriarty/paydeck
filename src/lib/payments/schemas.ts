import { z } from "zod";
import { assertionSchema } from "../passkey/schemas";
import { walletAddressSchema, usernameSchema } from "../validation/schemas";

export const idempotencyKeySchema = z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/);

const amountBaseUnits = z.string().regex(/^[1-9]\d{0,38}$/);

export const recipientReferenceSchema = z.string().regex(/^rcp_[A-Za-z0-9_-]{20,300}\.[A-Za-z0-9_-]{20,64}$/);
export const addressReferenceSchema = z.string().regex(/^adr_[A-Za-z0-9_-]{20,300}\.[A-Za-z0-9_-]{20,64}$/);
export const invoiceReferenceSchema = z.string().regex(/^inv_[A-Za-z0-9_-]{20,40}$/);

/**
 * Exactly one target. The client never sends a wallet address for the recipient. `inputAmountBaseUnits` is
 * required for a username payment. For an invoice it is ignored: the server calculates the input from the invoice.
 */
export const orderRequestSchema = z
  .object({
    recipientReference: recipientReferenceSchema.nullish(),
    addressReference: addressReferenceSchema.nullish(),
    invoiceReference: invoiceReferenceSchema.nullish(),
    inputMint: walletAddressSchema,
    inputAmountBaseUnits: amountBaseUnits.optional(),
    /** Normal Pay only: what the recipient gets for a token other than USDC. Absent keeps the swap to USDC. An invoice always settles USDC. */
    recipientGets: z.enum(["send_as_is", "convert_usdc"]).optional(),
    /** Solana Pay transfer request only: read-only reference keys and a memo for the transfer. Address payments only. */
    references: z.array(walletAddressSchema).max(5).optional(),
    memo: z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/).optional(),
    /** Wallet the payer will sign with. Untrusted routing hint (D-48): a value that does not parse is dropped, never an error. */
    signingWallet: z.string().max(40).optional().catch(undefined),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict()
  .refine((v) => [v.recipientReference, v.addressReference, v.invoiceReference].filter(Boolean).length === 1, {
    message: "Provide exactly one target.",
  })
  .refine((v) => !(v.recipientReference || v.addressReference) || v.inputAmountBaseUnits !== undefined, { message: "Provide an amount." })
  .refine((v) => !(v.references?.length || v.memo) || (!!v.addressReference && v.recipientGets !== "convert_usdc"), { message: "References and a memo apply to a direct address payment only." })
  .refine((v) => !v.invoiceReference || v.recipientGets !== "send_as_is", { message: "An invoice always settles in USDC." });

/**
 * Guest invoice checkout. The guest names only their own wallet. The mint (when present) must be USDC,
 * which the service checks. The amount is accepted for compatibility with the wallet app return flow and
 * is ignored: the amount, recipient, currency and tolerance always come from the invoice. Any other field is refused.
 */
export const guestInvoiceOrderSchema = z
  .object({
    payerWallet: walletAddressSchema,
    inputMint: walletAddressSchema.optional(),
    inputAmountBaseUnits: amountBaseUnits.optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

const resolveUsernameSchema = z.object({ username: z.string().max(41).transform((v) => v.replace(/^@/, "")).pipe(usernameSchema) }).strict();
/** A pasted wallet address. Length and alphabet only here; the 32 byte decode and the chain check run in the service. */
const resolveAddressSchema = z.object({ address: walletAddressSchema }).strict();
/** Exactly one of a username or a wallet address. */
export const resolveRequestSchema = z.union([resolveUsernameSchema, resolveAddressSchema]);

export const executeRequestSchema = z.object({
  reference: z.string().regex(/^pay_[A-Za-z0-9_-]{20,40}$/),
  requestId: z.string().min(1).max(200),
  signedTransaction: z.string().min(1).max(6000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  idempotencyKey: idempotencyKeySchema,
  /** Guest proof: the payer wallet of a guest order. Only guest checkouts send it. A signed in payer does not. */
  guestWallet: walletAddressSchema.optional(),
  /** Wallet name and platform for refusal logs only. Untrusted, never used for a decision. */
  walletName: z.string().trim().max(60).optional(),
  walletPlatform: z.enum(["extension", "in-app", "deeplink", "embedded"]).optional(),
  /** Paydeck passkey check (embedded wallets with the check on). Verified server side against a challenge bound to this reference. */
  passkey: assertionSchema.optional(),
});

export const createInvoiceSchema = z
  .object({
    description: z.string().trim().min(1).max(280),
    amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/),
    currency: z.enum(["NGN", "USD", "EUR"]),
    expiry: z.enum(["15m", "1h", "24h"]).optional(),
    /** Save as a private Draft instead of publishing. */
    draft: z.boolean().optional(),
  })
  .strict();

export const upgradeSchema = z.object({ businessName: z.string().trim().min(1).max(120) }).strict();

export const referenceSchema = z.string().regex(/^pay_[A-Za-z0-9_-]{20,40}$/);

export const refundReferenceSchema = z.string().regex(/^ref_[A-Za-z0-9_-]{20,40}$/);

/** Exactly one of `full` or a decimal USDC `amount`. The destination is never supplied by the client. */
export const createRefundSchema = z
  .object({
    paymentReference: referenceSchema,
    amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,6})?$/).optional(),
    full: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => (v.amount !== undefined) !== (v.full === true), { message: "Provide either an amount or full." });

/** The browser sends only the signed transaction (base64). Everything else is decided by the server. */
export const submitSignedRefundSchema = z
  .object({ signedTransaction: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).min(100).max(2000), passkey: assertionSchema.optional() })
  .strict();

export const verifyRefundSchema = z
  .object({ signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/).optional() })
  .strict();
