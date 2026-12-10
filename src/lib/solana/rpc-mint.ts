import { z } from "zod";
import type { ParsedAccountInfo } from "./mint-policy";

const responseSchema = z.object({
  result: z.object({
    value: z.array(z.object({ owner: z.string(), data: z.unknown() }).nullable()),
  }),
});

/** Fetches mint accounts with `getMultipleAccounts` (jsonParsed). Inspection only, no market data. */
export async function fetchMintAccounts(
  rpcUrl: string,
  mints: string[],
  fetchImpl: typeof fetch = fetch,
  /** SOLANA_RPC_FALLBACK_URL. Used only when the primary is unreachable or answers non-2xx. */
  fallbackUrl?: string,
): Promise<(ParsedAccountInfo | null)[]> {
  if (mints.length === 0) return [];
  if (mints.length > 100) throw new RangeError("too_many_mints");
  const post = (url: string) =>
    fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getMultipleAccounts",
        params: [mints, { encoding: "jsonParsed", commitment: "finalized" }],
      }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
  let res: Response | undefined;
  try {
    res = await post(rpcUrl);
  } catch {
    res = undefined;
  }
  if ((!res || !res.ok) && fallbackUrl) {
    try {
      res = await post(fallbackUrl);
    } catch {
      res = undefined;
    }
  }
  if (!res) throw new Error("rpc_unavailable");
  if (!res.ok) throw new Error("rpc_unavailable");
  const parsed = responseSchema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success || parsed.data.result.value.length !== mints.length) throw new Error("rpc_malformed");
  return parsed.data.result.value;
}
