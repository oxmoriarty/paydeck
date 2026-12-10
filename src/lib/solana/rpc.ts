import { z } from "zod";

export class RpcError extends Error {
  constructor(public code: "unavailable" | "malformed" | "rpc_error") {
    super(code);
  }
}

const tokenBalance = z.object({
  accountIndex: z.number(),
  mint: z.string(),
  owner: z.string().optional(),
  programId: z.string().optional(),
  uiTokenAmount: z.object({ amount: z.string(), decimals: z.number() }),
});

export const parsedTransactionSchema = z.object({
  slot: z.number(),
  meta: z
    .object({
      err: z.unknown().nullable(),
      preBalances: z.array(z.number()),
      postBalances: z.array(z.number()),
      preTokenBalances: z.array(tokenBalance).nullish(),
      postTokenBalances: z.array(tokenBalance).nullish(),
    })
    .nullable(),
  transaction: z.object({
    signatures: z.array(z.string()),
    message: z.object({
      recentBlockhash: z.string(),
      accountKeys: z.array(z.object({ pubkey: z.string(), signer: z.boolean() })),
    }),
  }),
});
export type ParsedTx = z.infer<typeof parsedTransactionSchema>;

export interface SignatureStatus {
  confirmationStatus: "processed" | "confirmed" | "finalized" | null;
  err: unknown | null;
}

/** The only RPC operations Paydeck uses. RPC is for chain inspection and verification, never market data. */
export interface SolanaRpc {
  getSignatureStatus(signature: string): Promise<SignatureStatus | null>;
  /** Finalized commitment only. Returns null when the transaction is not available at finalized. */
  getFinalizedTransaction(signature: string): Promise<ParsedTx | null>;
  isBlockhashValid(blockhash: string): Promise<boolean>;
  getRecentSignatures(address: string, limit: number): Promise<string[]>;
  accountExists(address: string): Promise<boolean>;
  getMinimumBalanceForRentExemption(dataSize: number): Promise<bigint>;
  /** Finalized blockhash used to build refund transactions. */
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
}

const envelope = z.object({ result: z.unknown().optional(), error: z.unknown().optional() });

export class HttpSolanaRpc implements SolanaRpc {
  constructor(
    private url: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(method: string, params: unknown[]): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
    } catch {
      throw new RpcError("unavailable");
    }
    if (!res.ok) throw new RpcError("unavailable");
    const body = envelope.safeParse(await res.json().catch(() => undefined));
    if (!body.success) throw new RpcError("malformed");
    if (body.data.error !== undefined) throw new RpcError("rpc_error");
    return body.data.result;
  }

  async getSignatureStatus(signature: string): Promise<SignatureStatus | null> {
    const r = z
      .object({
        value: z.array(
          z.object({ confirmationStatus: z.enum(["processed", "confirmed", "finalized"]).nullish(), err: z.unknown().nullable() }).nullable(),
        ),
      })
      .safeParse(await this.call("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]));
    if (!r.success || r.data.value.length !== 1) throw new RpcError("malformed");
    const v = r.data.value[0];
    return v ? { confirmationStatus: v.confirmationStatus ?? null, err: v.err } : null;
  }

  async getFinalizedTransaction(signature: string): Promise<ParsedTx | null> {
    const result = await this.call("getTransaction", [
      signature,
      { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 },
    ]);
    if (result === null || result === undefined) return null;
    const r = parsedTransactionSchema.safeParse(result);
    if (!r.success) throw new RpcError("malformed");
    return r.data;
  }

  async isBlockhashValid(blockhash: string): Promise<boolean> {
    const r = z.object({ value: z.boolean() }).safeParse(await this.call("isBlockhashValid", [blockhash, { commitment: "finalized" }]));
    if (!r.success) throw new RpcError("malformed");
    return r.data.value;
  }

  async getRecentSignatures(address: string, limit: number): Promise<string[]> {
    const r = z
      .array(z.object({ signature: z.string() }))
      .safeParse(await this.call("getSignaturesForAddress", [address, { limit, commitment: "finalized" }]));
    if (!r.success) throw new RpcError("malformed");
    return r.data.map((s) => s.signature);
  }

  async accountExists(address: string): Promise<boolean> {
    const r = z
      .object({ value: z.unknown().nullable() })
      .safeParse(await this.call("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }]));
    if (!r.success) throw new RpcError("malformed");
    return r.data.value !== null;
  }

  async getMinimumBalanceForRentExemption(dataSize: number): Promise<bigint> {
    const r = z.number().int().nonnegative().safeParse(await this.call("getMinimumBalanceForRentExemption", [dataSize]));
    if (!r.success) throw new RpcError("malformed");
    return BigInt(r.data);
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }> {
    const r = z
      .object({ value: z.object({ blockhash: z.string().min(32).max(44), lastValidBlockHeight: z.number().int().nonnegative() }) })
      .safeParse(await this.call("getLatestBlockhash", [{ commitment: "finalized" }]));
    if (!r.success) throw new RpcError("malformed");
    return { blockhash: r.data.value.blockhash, lastValidBlockHeight: BigInt(r.data.value.lastValidBlockHeight) };
  }
}
