import "server-only";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { ProviderUnavailableError } from "@/lib/market/portfolio";
import { json } from "@/lib/api/respond";
import { logError } from "@/lib/log";

/** Maps adapter failures to a safe response. Internal detail goes to logs as a code only. */
export function marketFailure(e: unknown) {
  const code = e instanceof CoinGeckoError ? e.code : e instanceof ProviderUnavailableError ? e.message : "unexpected";
  logError("market_data_failure", { code });
  return json({ error: "market_unavailable", message: "Token data is unavailable right now. Try again shortly." }, 503);
}
