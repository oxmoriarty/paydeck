import { z } from "zod";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { sendAsIsAvailable } from "@/server/account";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { JupiterError } from "@/lib/jupiter/client";
import { checkRoute } from "@/lib/jupiter/route";
import { evaluateEligibility, REASON_TEXT } from "@/lib/market/eligibility";
import { formatDecimal } from "@/lib/market/decimal";
import { MINT_PATTERN } from "@/lib/market/service";
import { adminClient } from "@/lib/supabase/admin";
import { marketService, portfolioService } from "@/server/market";
import { onboardingState } from "@/server/services/onboarding";
import { marketFailure } from "@/server/market/http";
import { jupiterClient, PaymentsNotConfigured, paymentDeps, usdcMint } from "@/server/payments";
import { inspectSendAsIs } from "@/lib/payments/send-as-is";
import { isNativeSolMint } from "@/lib/payments/recipient-gets";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { logError } from "@/lib/log";

const bodySchema = z.object({
  mint: z.string().regex(MINT_PATTERN),
  amountBaseUnits: z.string().regex(/^[1-9]\d{0,38}$/),
  /** USDC base units the payment must settle (advisory here, enforced again when the order is created). */
  minimumUsdcBaseUnits: z.string().regex(/^[1-9]\d{0,38}$/).optional(),
  /** Send as is: check the token for a direct transfer (current price and token rules) instead of a swap to USDC. */
  recipientGets: z.enum(["send_as_is", "convert_usdc"]).optional(),
});

/**
 * Re-checks one token at the intended payment size. Market data is CoinGecko, mint state is RPC,
 * and Jupiter is used only to establish that an executable route to USDC exists. A token that passes
 * the market and mint gates but has no route is rejected. If Jupiter is unavailable the check fails
 * closed with 503 instead of reporting `eligible`.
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
    const amountBaseUnits = BigInt(parsed.data.amountBaseUnits);
    const state = await onboardingState(user);
    if (state.stage !== "complete") return errors.forbidden();
    const balance = await portfolioService().balanceOf(state.walletAddress, parsed.data.mint);
    // USDC is paid by direct transfer: no market, route, liquidity or price impact rules apply. Only the balance does.
    if (parsed.data.mint === usdcMint()) {
      const enough = balance.spendable >= amountBaseUnits;
      return json({
        mint: parsed.data.mint,
        status: enough ? "eligible" : "rejected",
        reasons: enough ? [] : [{ code: "INSUFFICIENT_BALANCE", message: REASON_TEXT.INSUFFICIENT_BALANCE }],
        warnings: [],
        freshness: "fresh",
        notionalUsd: null,
        marketFetchedAt: null,
      });
    }
    if (parsed.data.recipientGets === "send_as_is" && !parsed.data.minimumUsdcBaseUnits && (await sendAsIsAvailable(user.id))) {
      // Nothing is swapped, so there is no route, liquidity or price impact check. Only a current CoinGecko price and the token rules.
      let deps;
      try {
        deps = paymentDeps();
      } catch (e) {
        if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
        throw e;
      }
      const checked = await inspectSendAsIs(deps, parsed.data.mint);
      if (!checked.ok && checked.unavailable) return json({ error: "market_unavailable", message: "Token data is unavailable right now. Try again shortly." }, 503);
      // Native SOL is not a token account: its balance and fee reserve are checked when the order is created.
      const reasons = checked.ok ? (isNativeSolMint(parsed.data.mint) || balance.spendable >= amountBaseUnits ? [] : (["INSUFFICIENT_BALANCE"] as const)) : checked.reasons;
      return json({
        mint: parsed.data.mint,
        status: reasons.length === 0 ? "eligible" : "rejected",
        reasons: reasons.map((code) => ({ code, message: REASON_TEXT[code] })),
        warnings: [],
        freshness: "fresh",
        notionalUsd: null,
        marketFetchedAt: null,
      });
    }
    const payment = {
      spendableBaseUnits: balance.spendable,
      frozenBaseUnits: balance.frozen,
      minimumUsdcBaseUnits: parsed.data.minimumUsdcBaseUnits === undefined ? undefined : BigInt(parsed.data.minimumUsdcBaseUnits),
    };
    const { market, inspection, result: gate } = await marketService().checkEligibility(parsed.data.mint, amountBaseUnits, undefined, payment);
    let result = gate;
    if (gate.status !== "rejected") {
      const outputMint = usdcMint();
      if (!outputMint) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
      try {
        const route = await checkRoute(jupiterClient(), { inputMint: parsed.data.mint, outputMint, amountBaseUnits });
        result = evaluateEligibility({ market, mint: inspection, now: Date.now(), amountBaseUnits, route, ...payment });
      } catch (e) {
        if (!(e instanceof JupiterError)) throw e;
        logError("route_check_failure", { code: e.code });
        return json({ error: "route_unavailable", message: "Route checks are unavailable right now. Try again shortly." }, 503);
      }
    }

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
      if (error) logError("snapshot_write_failed", { code: error.code });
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
