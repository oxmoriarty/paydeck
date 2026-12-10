import { z } from "zod";
import { walletAddressSchema, usernameSchema } from "../validation/schemas";

export const idempotencyKeySchema = z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/);

export const orderRequestSchema = z.object({
  recipientUsername: usernameSchema,
  inputMint: walletAddressSchema,
  inputAmountBaseUnits: z.string().regex(/^[1-9]\d{0,38}$/),
  idempotencyKey: idempotencyKeySchema,
});

export const executeRequestSchema = z.object({
  reference: z.string().regex(/^pay_[A-Za-z0-9_-]{20,40}$/),
  requestId: z.string().min(1).max(200),
  signedTransaction: z.string().min(1).max(6000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  idempotencyKey: idempotencyKeySchema,
});

export const referenceSchema = z.string().regex(/^pay_[A-Za-z0-9_-]{20,40}$/);
