import "server-only";
import { z } from "zod";
import { parseTransferFeeSupport } from "./solana/transfer-fee";
import { PUBLIC_ORDER_DEFAULTS } from "./security/public-order-limit";
import { parseAdminLimit } from "./security/admin-rate-limit";
import { DEFAULT_TOLERANCE_BPS, parseToleranceBps } from "./invoices/settlement";

const serverSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SIWS_DOMAIN: z.string().min(1),
  SIWS_URI: z.string().url(),
  RATE_LIMIT_SECRET: z.string().min(16),
  /** Invoice minimum settlement tolerance in basis points. Unset or empty means 50. Invalid values are rejected, never defaulted. */
  INVOICE_SETTLEMENT_TOLERANCE_BPS: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      try {
        return parseToleranceBps(raw);
      } catch (e) {
        ctx.addIssue({ code: "custom", message: (e as Error).message });
        return DEFAULT_TOLERANCE_BPS;
      }
    }),
  /** Public invoice payment-order limits per minute (integer 1 to 10000). Invalid or unset values use the default. */
  PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN: z
    .string()
    .optional()
    .transform((raw) => parseAdminLimit(raw, PUBLIC_ORDER_DEFAULTS.perCaller)),
  PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN: z
    .string()
    .optional()
    .transform((raw) => parseAdminLimit(raw, PUBLIC_ORDER_DEFAULTS.perInvoice)),
  /**
   * Embedded wallets (Openfort). Optional. Both publishable keys must be set to turn the feature on; see
   * src/lib/embedded/config.ts. Never required, never validated as a failure: a bad value just leaves it off.
   * All three are public values. Paydeck uses no Openfort secret key.
   */
  NEXT_PUBLIC_OPENFORT_PUBLISHABLE_KEY: z.string().optional(),
  NEXT_PUBLIC_OPENFORT_SHIELD_PUBLISHABLE_KEY: z.string().optional(),
  NEXT_PUBLIC_OPENFORT_SOLANA_RPC_URL: z.string().optional(),
  /** Single setting for Token-2022 transfer fee tokens. Unset or empty means off (fee tokens rejected). Only true or false are valid. */
  TOKEN_2022_TRANSFER_FEE_SUPPORT: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      try {
        return parseTransferFeeSupport(raw);
      } catch (e) {
        ctx.addIssue({ code: "custom", message: (e as Error).message });
        return false;
      }
    }),
});

export type ServerEnv = z.infer<typeof serverSchema>;

let cached: ServerEnv | undefined;

/** Validated lazily so `next build` works without secrets. Throws a generic error if misconfigured. */
export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => (i.code === "custom" ? `${i.path.join(".")} (${i.message})` : i.path.join("."))).join(", ");
    throw new Error(`Server configuration is incomplete: ${missing}`);
  }
  cached = parsed.data;
  return cached;
}
