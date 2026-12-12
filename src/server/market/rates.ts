import "server-only";
import type { UsdRates } from "@/lib/market/fx";
import { marketService } from "@/server/market";

/** CoinGecko derived rates for informational estimates, or null when unavailable. Never throws. */
export async function usdRatesOrNull(): Promise<UsdRates | null> {
  try {
    return await marketService().usdRates();
  } catch {
    return null;
  }
}
