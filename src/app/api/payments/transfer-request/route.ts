import { z } from "zod";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { resolveTransferRequest } from "@/lib/payments/transfer-request";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { clientIp, hashIp } from "@/lib/security/ip";
import { targetDeps } from "@/server/invoices";
import { PaymentsNotConfigured, walletForUser } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { logError } from "@/lib/log";

const bodySchema = z.object({ uri: z.string().min(8).max(512) }).strict();

/**
 * Validates a scanned Solana Pay transfer request (`solana:<recipient>?amount=...`) for a signed in payer and returns the
 * locked payment details: checked recipient with a signed address reference, token, exact amount, references and memo.
 * Transaction requests are refused. Nothing is created or sent here.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  const allowed = await checkRateLimits(rateLimitStore(), [
    { policy: POLICIES.recipientResolve, subject: user.id },
    { policy: POLICIES.recipientResolveIp, subject: ip },
  ]);
  if (!allowed) return errors.rateLimited();
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();

  const payer = await walletForUser(user.id);
  if (!payer) return json({ error: "wallet_required", message: "Verify your wallet before paying." }, 403);
  try {
    const result = await resolveTransferRequest(targetDeps(), { userId: user.id, wallet: payer.wallet }, parsed.data.uri);
    if (!result.ok) return json({ error: result.error, message: result.message }, result.status);
    return json({ transfer: result.transfer });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured || e instanceof CoinGeckoError) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("transfer_request_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
