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
): Promise<(ParsedAccountInfo | null)[]> {
  if (mints.length === 0) return [];
  if (mints.length > 100) throw new RangeError("too_many_mints");
  const res = await fetchImpl(rpcUrl, {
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
  if (!res.ok) throw new Error("rpc_unavailable");
  const parsed = responseSchema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success || parsed.data.result.value.length !== mints.length) throw new Error("rpc_malformed");
  return parsed.data.result.value;
}
