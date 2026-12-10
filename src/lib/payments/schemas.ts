import { z } from "zod";
import { walletAddressSchema, usernameSchema } from "../validation/schemas";

export const idempotencyKeySchema = z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/);

const amountBaseUnits = z.string().regex(/^[1-9]\d{0,38}$/);

export const recipientReferenceSchema = z.string().regex(/^rcp_[A-Za-z0-9_-]{20,300}\.[A-Za-z0-9_-]{20,64}$/);
export const invoiceReferenceSchema = z.string().regex(/^inv_[A-Za-z0-9_-]{20,40}$/);
export const requestReferenceSchema = z.string().regex(/^req_[A-Za-z0-9_-]{20,40}$/);

/** Exactly one target. The client never sends a wallet address for the recipient. */
export const orderRequestSchema = z
  .object({
    recipientReference: recipientReferenceSchema.nullish(),
    invoiceReference: invoiceReferenceSchema.nullish(),
    paymentRequestReference: requestReferenceSchema.nullish(),
    inputMint: walletAddressSchema,
    inputAmountBaseUnits: amountBaseUnits,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict()
  .refine((v) => [v.recipientReference, v.invoiceReference, v.paymentRequestReference].filter(Boolean).length === 1, {
    message: "Provide exactly one target.",
  });

export const guestInvoiceOrderSchema = z
  .object({
    payerWallet: walletAddressSchema,
    inputMint: walletAddressSchema,
    inputAmountBaseUnits: amountBaseUnits,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

export const resolveRequestSchema = z.object({ username: z.string().max(41).transform((v) => v.replace(/^@/, "")).pipe(usernameSchema) }).strict();

export const executeRequestSchema = z.object({
  reference: z.string().regex(/^pay_[A-Za-z0-9_-]{20,40}$/),
  requestId: z.string().min(1).max(200),
  signedTransaction: z.string().min(1).max(6000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  idempotencyKey: idempotencyKeySchema,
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

export const createRequestSchema = z
  .object({
    payerUsername: usernameSchema.nullish(),
    amountMode: z.enum(["fiat", "token"]),
    /** Fiat code, or "USDC" for the legacy USDC request. Ignored when `tokenMint` is set (the symbol comes from CoinGecko). */
    currency: z.enum(["NGN", "USD", "EUR", "USDC"]).optional(),
    /** Token requests only. The requested token. Eligibility and price come from CoinGecko on the server. */
    tokenMint: walletAddressSchema.optional(),
    /** Major units. Token requests may use up to the token's decimals (checked on the server). */
    amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,18})?$/),
    description: z.string().trim().max(280).nullish(),
    expiry: z.enum(["15m", "1h", "24h", "7d"]).optional(),
  })
  .strict()
  .refine((v) => (v.amountMode === "token" ? v.tokenMint !== undefined || v.currency === "USDC" : v.currency !== undefined && v.currency !== "USDC" && v.tokenMint === undefined), {
    message: "Provide a fiat currency, or for a token request a token mint.",
  });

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

export const verifyRefundSchema = z
  .object({ signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/).optional() })
  .strict();
