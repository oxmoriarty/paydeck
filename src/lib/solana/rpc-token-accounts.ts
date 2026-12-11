import { z } from "zod";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./mint-policy";

/** One parsed SPL token account owned by a wallet. */
export interface WalletTokenAccount {
  address: string;
  mint: string;
  program: "token" | "token-2022";
  amount: bigint;
  decimals: number;
  state: "initialized" | "frozen" | "uninitialized";
}

const accountsSchema = z.object({
  result: z.object({
    value: z.array(
      z.object({
        pubkey: z.string(),
        account: z.object({
          data: z.object({
            parsed: z.object({
              info: z.object({
                mint: z.string(),
                state: z.enum(["initialized", "frozen", "uninitialized"]),
                tokenAmount: z.object({ amount: z.string().regex(/^\d{1,40}$/), decimals: z.number().int().min(0).max(255) }),
              }),
            }),
          }),
        }),
      }),
    ),
  }),
});

/**
 * Lists a wallet's token accounts with `getTokenAccountsByOwner` (jsonParsed), once per token program
 * (Token and Token-2022). Chain inspection only: balances, decimals and account state. No market data.
 * Throws "rpc_unavailable" or "rpc_malformed". A malformed entry fails the whole read so a balance is
 * never silently dropped.
 */
export async function fetchWalletTokenAccounts(
  rpcUrl: string,
  owner: string,
  fetchImpl: typeof fetch = fetch,
  /** SOLANA_RPC_FALLBACK_URL. Used only when the primary is unreachable or answers non-2xx. */
  fallbackUrl?: string,
): Promise<WalletTokenAccount[]> {
  const read = async (programId: string, program: WalletTokenAccount["program"]): Promise<WalletTokenAccount[]> => {
    const post = (url: string) =>
      fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTokenAccountsByOwner",
          params: [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
        }),
        signal: AbortSignal.timeout(10_000),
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
    if (!res || !res.ok) throw new Error("rpc_unavailable");
    const parsed = accountsSchema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new Error("rpc_malformed");
    return parsed.data.result.value.map((v) => {
      const info = v.account.data.parsed.info;
      return {
        address: v.pubkey,
        mint: info.mint,
        program,
        amount: BigInt(info.tokenAmount.amount),
        decimals: info.tokenAmount.decimals,
        state: info.state,
      };
    });
  };
  const [classic, t22] = await Promise.all([read(TOKEN_PROGRAM, "token"), read(TOKEN_2022_PROGRAM, "token-2022")]);
  return [...classic, ...t22];
}
