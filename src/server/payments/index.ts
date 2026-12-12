import "server-only";
import { z } from "zod";
import { JupiterClient } from "@/lib/jupiter/client";
import { PaymentStore, StoreError, type DbRpc } from "@/lib/payments/store";
import type { PaymentDeps } from "@/lib/payments/service";
import { networkProblems } from "@/lib/solana/network";
import { HttpSolanaRpc } from "@/lib/solana/rpc";
import { transferFeeSupportFromEnv } from "@/lib/solana/transfer-fee";
import { adminClient } from "@/lib/supabase/admin";
import { normalizeUsername } from "@/lib/validation/username";
import { marketService, portfolioService } from "@/server/market";
import { logError } from "@/lib/log";

const env = z.object({
  SOLANA_RPC_URL: z.string().url(),
  SOLANA_RPC_FALLBACK_URL: z.string().url().optional().or(z.literal("")),
  SOLANA_USDC_MINT: z.string().min(32),
  SOLANA_USDC_TOKEN_PROGRAM: z.string().min(32),
  JUPITER_API_BASE_URL: z.string().url().optional().or(z.literal("")),
  JUPITER_API_KEY: z.string().optional(),
  PAYMENT_ORDER_EXPIRY_SECONDS: z.coerce.number().int().min(15).max(600).optional().or(z.literal("").transform(() => undefined)),
});

const DEFAULT_ORDER_EXPIRY_SECONDS = 60;

export const supabaseRpc: DbRpc = async (fn, args) => {
  const { data, error } = await adminClient().rpc(fn, args);
  if (error) {
    logError("payment_db_error", { fn, code: error.code });
    throw new StoreError(error.code === "23505" ? "unique_violation" : "db_error");
  }
  return data;
};

let jupiter: JupiterClient | undefined;
let deps: PaymentDeps | undefined;

export class PaymentsNotConfigured extends Error {}

/**
 * Lazily configured so `next build` works without secrets. Jupiter works keyless at the documented
 * keyless tier, so only the RPC URL and USDC settings are mandatory here.
 */
export function paymentDeps(): PaymentDeps {
  if (deps) return deps;
  const parsed = env.safeParse(process.env);
  if (!parsed.success) throw new PaymentsNotConfigured();
  // Fail closed: a deployment whose network, USDC mint, token program and RPC disagree never serves payments.
  if (networkProblems(process.env).length > 0) throw new PaymentsNotConfigured();
  const e = parsed.data;
  jupiter = new JupiterClient({ baseUrl: e.JUPITER_API_BASE_URL || undefined, apiKey: e.JUPITER_API_KEY || undefined });
  deps = {
    store: new PaymentStore(supabaseRpc),
    jupiter,
    rpc: new HttpSolanaRpc(e.SOLANA_RPC_URL, fetch, e.SOLANA_RPC_FALLBACK_URL || undefined),
    market: marketService(),
    balanceOf: (wallet, mint) => portfolioService().balanceOf(wallet, mint),
    config: {
      usdcMint: e.SOLANA_USDC_MINT,
      usdcTokenProgram: e.SOLANA_USDC_TOKEN_PROGRAM,
      orderExpirySeconds: e.PAYMENT_ORDER_EXPIRY_SECONDS ?? DEFAULT_ORDER_EXPIRY_SECONDS,
      transferFeeSupport: transferFeeSupportFromEnv(process.env.TOKEN_2022_TRANSFER_FEE_SUPPORT),
    },
  };
  return deps;
}

/** Jupiter client for route checks. Does not require the RPC or market configuration. */
export function jupiterClient(): JupiterClient {
  if (jupiter) return jupiter;
  const parsed = env.pick({ JUPITER_API_BASE_URL: true, JUPITER_API_KEY: true }).safeParse(process.env);
  const e = parsed.success ? parsed.data : {};
  jupiter = new JupiterClient({ baseUrl: e.JUPITER_API_BASE_URL || undefined, apiKey: e.JUPITER_API_KEY || undefined });
  return jupiter;
}

export function usdcMint(): string {
  return process.env.SOLANA_USDC_MINT ?? "";
}

export interface WalletOwner {
  userId: string;
  wallet: string;
}

export async function walletForUser(userId: string): Promise<WalletOwner | null> {
  const { data } = await adminClient().from("wallets").select("address").eq("user_id", userId).maybeSingle();
  return data ? { userId, wallet: data.address as string } : null;
}

/** Resolves a username to the verified wallet. The client never supplies a destination. */
export async function resolveRecipient(username: string): Promise<WalletOwner | null> {
  const db = adminClient();
  const { data: profile } = await db.from("profiles").select("id").eq("username_normalized", normalizeUsername(username)).maybeSingle();
  if (!profile) return null;
  return walletForUser(profile.id as string);
}
