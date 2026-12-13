import "server-only";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { ProviderUnavailableError } from "@/lib/market/portfolio";
import { json } from "@/lib/api/respond";
import { logError } from "@/lib/log";

/** Safe fields for the log line: codes, the endpoint template and counts only. Never an address, a query or the key. */
export function marketFailureFields(e: unknown): Record<string, string | number | undefined> {
  if (e instanceof CoinGeckoError) {
    return { code: e.code, status: e.status, errorKind: e.detail.kind, endpoint: e.detail.endpoint, addresses: e.detail.addresses };
  }
  if (e instanceof ProviderUnavailableError) {
    const cause = e.cause ? marketFailureFields(e.cause) : {};
    return { ...cause, code: e.message, stage: e.stage, ...(e.cause ? { causeCode: e.cause.code } : {}) };
  }
  return { code: "unexpected" };
}

/** Which provider failed, as a safe value for the client. CoinGecko problems are "market", RPC problems are "wallet". */
export function marketFailureSource(e: unknown): "market" | "wallet" {
  return e instanceof ProviderUnavailableError && e.provider === "rpc" ? "wallet" : "market";
}

/** Maps adapter failures to a safe response. Internal detail goes to logs as codes only. */
export function marketFailure(e: unknown) {
  logError("market_data_failure", marketFailureFields(e));
  const source = marketFailureSource(e);
  return json({ error: "market_unavailable", source, message: "Token data is unavailable right now. Try again shortly." }, 503);
}
