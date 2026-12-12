import { z } from "zod";
import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { FIAT } from "@/lib/market/fx";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { preferredCurrency } from "@/server/account";
import { portfolioService } from "@/server/market";
import { marketFailure } from "@/server/market/http";
import { onboardingState } from "@/server/services/onboarding";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

const query = z.object({ currency: z.enum(FIAT).optional() });

/**
 * The signed in user's wallet portfolio: only tokens with a spendable balance above zero and a
 * positive, reliable CoinGecko valuation in the requested currency, aggregated per mint. The currency is the
 * account's preferred currency unless the caller names another. Visibility is not payment eligibility.
 */
export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  serverEnv();
  const parsed = query.safeParse({ currency: new URL(request.url).searchParams.get("currency") ?? undefined });
  if (!parsed.success) return errors.badRequest();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.tokenList, subject: user.id }]))) return errors.rateLimited();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();

  try {
    return json(await portfolioService().portfolio(state.walletAddress, parsed.data.currency ?? (await preferredCurrency(user.id))));
  } catch (e) {
    return marketFailure(e);
  }
}
