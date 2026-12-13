import { z } from "zod";

/**
 * Shapes follow the Swap API V2 OpenAPI spec and guide read on 2026-12-10:
 *  - https://dev.jup.ag/docs/swap/order-and-execute.md
 *  - https://developers.jup.ag/docs/api-reference/swap/order.md
 *  - https://developers.jup.ag/docs/api-reference/swap/execute.md
 * Unknown extra fields are tolerated. Fields Paydeck depends on are validated strictly.
 */
export const ROUTERS = ["metis", "jupiterz", "dflow", "okx"] as const;

const numericString = z.string().regex(/^\d{1,39}$/);

export const orderResponseSchema = z.looseObject({
  mode: z.string().optional(),
  inputMint: z.string(),
  outputMint: z.string(),
  inAmount: numericString,
  outAmount: numericString,
  otherAmountThreshold: numericString.optional(),
  swapMode: z.string().optional(),
  slippageBps: z.number().optional(),
  /** Percentage points, negative is a loss (for example -0.1 means -0.1%). */
  priceImpact: z.number().optional(),
  feeMint: z.string().optional(),
  feeBps: z.number().optional(),
  platformFee: z
    .looseObject({ amount: numericString.optional(), feeBps: z.number().optional(), feeMint: z.string().optional() })
    .optional(),
  signatureFeeLamports: z.number().optional(),
  signatureFeePayer: z.string().nullable().optional(),
  prioritizationFeeLamports: z.number().optional(),
  prioritizationFeePayer: z.string().nullable().optional(),
  rentFeeLamports: z.number().optional(),
  rentFeePayer: z.string().nullable().optional(),
  router: z.enum(ROUTERS),
  transactionVersion: z.number().optional(),
  transaction: z.string().nullable().optional(),
  lastValidBlockHeight: z.string().optional(),
  gasless: z.boolean().optional(),
  requestId: z.string().min(1).max(200),
  taker: z.string().nullable().optional(),
  /** Documented as a string ("Quote expiration timestamp for RFQ swaps"), unit unspecified. Numbers are accepted too. See parseExpireAt. */
  expireAt: z.union([z.string(), z.number()]).optional(),
  errorCode: z.number().optional(),
  errorMessage: z.string().optional(),
});
export type OrderResponse = z.infer<typeof orderResponseSchema>;

export const executeResponseSchema = z.looseObject({
  status: z.enum(["Success", "Failed"]),
  signature: z.string().optional(),
  slot: z.string().optional(),
  code: z.number(),
  error: z.string().optional(),
  totalInputAmount: numericString.optional(),
  totalOutputAmount: numericString.optional(),
  inputAmountResult: numericString.optional(),
  outputAmountResult: numericString.optional(),
});
export type ExecuteResponse = z.infer<typeof executeResponseSchema>;

export const executeRejectionSchema = z.looseObject({ error: z.string().optional(), code: z.number().optional(), signature: z.string().optional() });
