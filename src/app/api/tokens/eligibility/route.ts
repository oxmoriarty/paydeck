import { z } from "zod";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { REASON_TEXT } from "@/lib/market/eligibility";
import { formatDecimal } from "@/lib/market/decimal";
import { MINT_PATTERN } from "@/lib/market/service";
import { adminClient } from "@/lib/supabase/admin";
import { marketService } from "@/server/market";
import { marketFailure } from "@/server/market/http";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

const bodySchema = z.object({
  mint: z.string().regex(MINT_PATTERN),
  amountBaseUnits: z.string().regex(/^[1-9]\d{0,38}$/),
});

/**
 * Re-checks one token at the intended payment size. Route feasibility comes from Jupiter in
 * Phase 3, so a market and mint pass returns `pending_route`, never `eligible`.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.tokenEligibility, subject: user.id }]))) return errors.rateLimited();

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();

  try {
    const { market, result } = await marketService().checkEligibility(parsed.data.mint, BigInt(parsed.data.amountBaseUnits));

    if (market && market.priceUsd !== null && market.liquidityUsd !== null && market.volume24hUsd !== null) {
      const { error } = await adminClient()
        .from("token_eligibility_snapshots")
        .insert({
          mint_address: market.mint,
          coingecko_asset_id: market.coingeckoId,
          price_usd: formatDecimal(market.priceUsd, 18),
          liquidity_usd: formatDecimal(market.liquidityUsd, 18),
          volume_24h_usd: formatDecimal(market.volume24hUsd, 18),
          market_data_at: new Date(market.fetchedAt).toISOString(),
          eligibility_status: result.status,
          rejection_reasons: result.reasons,
        });
      if (error) console.error("snapshot_write_failed", { code: error.code });
    }

    return json({
      mint: parsed.data.mint,
      status: result.status,
      reasons: result.reasons.map((code) => ({ code, message: REASON_TEXT[code] })),
      warnings: result.warnings,
      freshness: result.freshness,
      notionalUsd: result.notionalUsd === null ? null : formatDecimal(result.notionalUsd, 6),
      marketFetchedAt: market ? new Date(market.fetchedAt).toISOString() : null,
    });
  } catch (e) {
    return marketFailure(e);
  }
}
