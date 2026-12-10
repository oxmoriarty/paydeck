import "server-only";
import type { RefundDeps } from "@/lib/refunds/service";
import { RefundStore } from "@/lib/refunds/store";
import { paymentDeps, supabaseRpc } from "@/server/payments";

export function refundStore(): RefundStore {
  return new RefundStore(supabaseRpc);
}

/** Throws PaymentsNotConfigured when the RPC or USDC settings are missing. */
export function refundDeps(): RefundDeps {
  const p = paymentDeps();
  return { refunds: refundStore(), payments: p.store, rpc: p.rpc, config: { usdcMint: p.config.usdcMint, usdcTokenProgram: p.config.usdcTokenProgram } };
}
