import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { REASON_TEXT } from "@/lib/market/eligibility";
import { marketService } from "@/server/market";
import { marketFailure } from "@/server/market/http";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/** Token list sourced only from CoinGecko, with eligibility and freshness metadata. */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  serverEnv();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.tokenList, subject: user.id }]))) return errors.rateLimited();

  try {
    const list = await marketService().listTokens();
    return json({
      freshness: list.freshness,
      unavailable: list.unavailable,
      tokens: list.tokens.map((t) => ({
        mint: t.mint,
        symbol: t.symbol,
        name: t.name,
        decimals: t.decimals,
        priceUsd: t.priceUsd,
        status: t.eligibility.status,
        reasons: t.eligibility.reasons.map((code) => ({ code, message: REASON_TEXT[code] })),
        warnings: t.eligibility.warnings,
        freshness: t.eligibility.freshness,
      })),
    });
  } catch (e) {
    return marketFailure(e);
  }
}
