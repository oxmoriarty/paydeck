import { errors, json } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { formatDecimal } from "@/lib/market/decimal";
import { FxUnavailableError } from "@/lib/market/fx";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { marketService } from "@/server/market";
import { rateLimitStore } from "@/server/services/rate-limit-store";

/** CoinGecko derived USD to fiat rates (D-07) for estimating amounts. Estimates only. */
export async function GET(request: Request) {
  const env = serverEnv();
  const ip = hashIp(env.RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.fxRates, subject: ip }]))) return errors.rateLimited();
  try {
    const rates = await marketService().usdRates();
    return json({
      source: "coingecko",
      endpoint: rates.endpoint,
      fetchedAt: new Date(rates.fetchedAt).toISOString(),
      perUsd: { USD: "1", NGN: formatDecimal(rates.perUsd.NGN, 8), EUR: formatDecimal(rates.perUsd.EUR, 8) },
    });
  } catch (e) {
    if (e instanceof CoinGeckoError || e instanceof FxUnavailableError) return json({ error: "rates_unavailable", message: "Exchange rates are unavailable right now." }, 503);
    return errors.server();
  }
}
