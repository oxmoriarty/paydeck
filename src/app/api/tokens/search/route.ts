import { z } from "zod";
import { errors, json, sameOrigin } from "@/lib/api/respond";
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

const bodySchema = z.object({ mint: z.string().min(1).max(100), currency: z.enum(FIAT).optional() });

/**
 * Mint address search. An invalid address is answered without touching any provider. The outcome
 * (held, not_held, frozen_only, unsupported, not_indexed, ...) is always explicit and only `held`
 * is selectable.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.tokenSearch, subject: user.id }]))) return errors.rateLimited();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();

  try {
    return json(await portfolioService().searchMint(state.walletAddress, parsed.data.mint, parsed.data.currency ?? (await preferredCurrency(user.id))));
  } catch (e) {
    return marketFailure(e);
  }
}
