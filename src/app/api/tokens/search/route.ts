import { z } from "zod";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { FIAT } from "@/lib/market/fx";
import { SEARCH_QUERY_MAX } from "@/lib/market/token-search";
import { trustedClientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { preferredCurrency } from "@/server/account";
import { portfolioService } from "@/server/market";
import { marketFailure } from "@/server/market/http";
import { onboardingState } from "@/server/services/onboarding";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

const queryBody = z.object({ query: z.string().min(1).max(SEARCH_QUERY_MAX).regex(/^[^\u0000-\u001f\u007f]+$/), currency: z.enum(FIAT).optional() }).strict();
/** Legacy mint only body, still accepted. */
const mintBody = z.object({ mint: z.string().min(1).max(100), currency: z.enum(FIAT).optional() }).strict();

/**
 * Token search. `{ query }` searches by name, symbol or full mint address and returns up to ten rows
 * (held first), each with its full mint. Unheld or ineligible tokens are returned too so the client can
 * show them inactive. `{ mint }` keeps the original single mint outcome. Per user and per client
 * address rate limits. Results never decide payment eligibility, the order API rechecks everything.
 */
export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const raw = await request.json().catch(() => null);
  const q = queryBody.safeParse(raw);
  const m = q.success ? null : mintBody.safeParse(raw);
  if (!q.success && !m?.success) return errors.badRequest();
  // Unknown client address: skip the per address bucket instead of sharing one bucket (D-33). The per user limit still applies.
  const ip = trustedClientIp(request.headers);
  const allowed = await checkRateLimits(rateLimitStore(), [
    { policy: POLICIES.tokenSearch, subject: user.id },
    ...(ip === "unknown" ? [] : [{ policy: POLICIES.tokenSearchIp, subject: hashIp(env.RATE_LIMIT_SECRET, ip) }]),
  ]);
  if (!allowed) return errors.rateLimited();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();

  try {
    const currency = (q.success ? q.data.currency : m?.success ? m.data.currency : undefined) ?? (await preferredCurrency(user.id));
    if (q.success) return json(await portfolioService().searchTokens(state.walletAddress, q.data.query, currency));
    return json(await portfolioService().searchMint(state.walletAddress, m!.data!.mint, currency));
  } catch (e) {
    return marketFailure(e);
  }
}
