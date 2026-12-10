import "server-only";
import { z } from "zod";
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
