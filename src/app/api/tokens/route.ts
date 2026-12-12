import { z } from "zod";
import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { FIAT, type Fiat } from "@/lib/market/fx";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { preferredCurrency } from "@/server/account";
import { formatTokenAmount } from "@/lib/market/portfolio";
import { publicNetwork } from "@/lib/solana/network";
import { portfolioService } from "@/server/market";
import { marketFailure } from "@/server/market/http";
import { usdcMint } from "@/server/payments";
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

  const currency = parsed.data.currency ?? (await preferredCurrency(user.id));
  if (publicNetwork() === "devnet") return devnetPortfolio(state.walletAddress, currency);

  try {
    return json(await portfolioService().portfolio(state.walletAddress, currency));
  } catch (e) {
    return marketFailure(e);
  }
}

/**
 * Devnet test deployments only (NEXT_PUBLIC_SOLANA_NETWORK=devnet, which config validation refuses on a
 * Vercel Production deployment). Devnet tokens have no CoinGecko listing, so the valued list is empty and
 * USDC would never be selectable. The wallet's USDC balance is read from RPC only and offered as a direct
 * transfer. No price is invented: the row carries no value. CoinGecko is still queried for the normal list,
 * and its failure is not allowed to hide the USDC option.
 */
async function devnetPortfolio(wallet: string, currency: Fiat) {
  const service = portfolioService();
  let list: Awaited<ReturnType<typeof service.portfolio>> = { currency, tokens: [], truncated: false, partial: true };
  try {
    list = await service.portfolio(wallet, currency);
  } catch {
    // CoinGecko or the token account read failed. The direct USDC balance below is read separately.
  }
  try {
    const mint = usdcMint();
    const { spendable, frozen } = await service.balanceOf(wallet, mint);
    return json({
      ...list,
      directUsdc: { mint, decimals: 6, spendableBaseUnits: spendable.toString(), spendableText: formatTokenAmount(spendable, 6), frozenText: frozen > 0n ? formatTokenAmount(frozen, 6) : null },
    });
  } catch (e) {
    return marketFailure(e);
  }
}
