import bs58 from "bs58";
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

/** jsonParsed instruction. `parsed` is an object for known programs (system, token) and a string for memo. */
const instruction = z.object({
  programId: z.string(),
  program: z.string().optional(),
  parsed: z.unknown().optional(),
  accounts: z.array(z.string()).optional(),
});
export type ParsedInstruction = z.infer<typeof instruction>;

export const parsedTransactionSchema = z.object({
  slot: z.number(),
  meta: z
    .object({
      err: z.unknown().nullable(),
      /** Network and priority fee in lamports, charged to the fee payer (first account key). */
      fee: z.number().int().nonnegative().optional(),
      innerInstructions: z.array(z.object({ index: z.number(), instructions: z.array(instruction) })).nullish(),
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
      instructions: z.array(instruction).optional(),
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
  /** Current epoch (getEpochInfo, finalized). Used to resolve a Token-2022 transfer fee schedule. */
  getEpoch(): Promise<bigint>;
  /** SOL balance in lamports of a wallet (confirmed commitment). */
  getBalance(address: string): Promise<bigint>;
  /** Network fee in lamports the cluster would charge for a base64 encoded transaction message. Null when the blockhash is unknown. */
  getFeeForMessage(messageBase64: string): Promise<bigint | null>;
  /** Finalized blockhash used to build refund transactions. */
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** SPL token account data (mint, owner, amount, state). Null when the account does not exist or is not a token account. */
  getTokenAccount(address: string): Promise<TokenAccountInfo | null>;
  /** Addresses held by an address lookup table (confirmed commitment). Null when the account is missing, not owned by the lookup table program or not a valid table. */
  getAddressLookupTable(address: string): Promise<string[] | null>;
  /** Broadcasts a fully signed transaction (base64). Returns the first signature. Never treated as proof of payment. */
  sendTransaction(signedTransactionBase64: string): Promise<string>;
}

export interface TokenAccountInfo {
  mint: string;
  owner: string;
  amount: bigint;
  state: "initialized" | "frozen" | "uninitialized";
}

const tokenAccountSchema = z.object({
  value: z
    .object({
      data: z.object({
        parsed: z.object({
          type: z.string(),
          info: z.object({
            mint: z.string(),
            owner: z.string(),
            state: z.enum(["initialized", "frozen", "uninitialized"]),
            tokenAmount: z.object({ amount: z.string().regex(/^\d{1,40}$/) }),
          }),
        }),
      }),
    })
    .nullable(),
});

export const ADDRESS_LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const LOOKUP_TABLE_META_SIZE = 56;

/** Parses address lookup table account data: 56 byte header (type 1 = LookupTable) then 32 byte addresses. Null for any other shape. */
export function parseLookupTableData(data: Uint8Array): string[] | null {
  if (data.length < LOOKUP_TABLE_META_SIZE || (data.length - LOOKUP_TABLE_META_SIZE) % 32 !== 0) return null;
  if (Buffer.from(data.subarray(0, 4)).readUInt32LE(0) !== 1) return null;
  const out: string[] = [];
  for (let o = LOOKUP_TABLE_META_SIZE; o < data.length; o += 32) out.push(bs58.encode(data.subarray(o, o + 32)));
  return out;
}

const envelope = z.object({ result: z.unknown().optional(), error: z.unknown().optional() });

/**
 * JSON-RPC over HTTP. `fallbackUrl` (SOLANA_RPC_FALLBACK_URL) is used for Solana RPC reads only, and
 * only when the primary endpoint is unreachable or answers with a non-2xx status. A valid answer from
 * the primary, including "not found" or a JSON-RPC error, is never re-asked of the fallback, so the
 * fallback cannot be used to shop for a more favorable result. It is never used for CoinGecko or
 * Jupiter, which have their own adapters and no fallback.
 */
export class HttpSolanaRpc implements SolanaRpc {
  constructor(
    private url: string,
    private fetchImpl: typeof fetch = fetch,
    private fallbackUrl?: string,
  ) {}

  private async call(method: string, params: unknown[]): Promise<unknown> {
    try {
      return await this.callOnce(this.url, method, params);
    } catch (e) {
      if (this.fallbackUrl && e instanceof RpcError && e.code === "unavailable") return this.callOnce(this.fallbackUrl, method, params);
      throw e;
    }
  }

  private async callOnce(url: string, method: string, params: unknown[]): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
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

  /** Owner program and executable flag only (no account data). Null when the account does not exist. Used to vet address recipients. */
  async getAccountOwnerInfo(address: string): Promise<{ owner: string; executable: boolean } | null> {
    const r = z
      .object({ value: z.object({ owner: z.string(), executable: z.boolean() }).nullable() })
      .safeParse(await this.call("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }]));
    if (!r.success) throw new RpcError("malformed");
    return r.data.value;
  }

  async getMinimumBalanceForRentExemption(dataSize: number): Promise<bigint> {
    const r = z.number().int().nonnegative().safeParse(await this.call("getMinimumBalanceForRentExemption", [dataSize]));
    if (!r.success) throw new RpcError("malformed");
    return BigInt(r.data);
  }

  async getEpoch(): Promise<bigint> {
    const r = z.object({ epoch: z.number().int().nonnegative() }).safeParse(await this.call("getEpochInfo", [{ commitment: "finalized" }]));
    if (!r.success) throw new RpcError("malformed");
    return BigInt(r.data.epoch);
  }

  async getBalance(address: string): Promise<bigint> {
    const r = z.object({ value: z.number().int().nonnegative() }).safeParse(await this.call("getBalance", [address, { commitment: "confirmed" }]));
    if (!r.success) throw new RpcError("malformed");
    return BigInt(r.data.value);
  }

  async getFeeForMessage(messageBase64: string): Promise<bigint | null> {
    const r = z.object({ value: z.number().int().nonnegative().nullable() }).safeParse(await this.call("getFeeForMessage", [messageBase64, { commitment: "confirmed" }]));
    if (!r.success) throw new RpcError("malformed");
    return r.data.value === null ? null : BigInt(r.data.value);
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }> {
    const r = z
      .object({ value: z.object({ blockhash: z.string().min(32).max(44), lastValidBlockHeight: z.number().int().nonnegative() }) })
      .safeParse(await this.call("getLatestBlockhash", [{ commitment: "finalized" }]));
    if (!r.success) throw new RpcError("malformed");
    return { blockhash: r.data.value.blockhash, lastValidBlockHeight: BigInt(r.data.value.lastValidBlockHeight) };
  }

  async getTokenAccount(address: string): Promise<TokenAccountInfo | null> {
    const raw = await this.call("getAccountInfo", [address, { encoding: "jsonParsed", commitment: "confirmed" }]);
    if (raw && typeof raw === "object" && (raw as { value?: unknown }).value === null) return null;
    const r = tokenAccountSchema.safeParse(raw);
    // An account that is not a parsed SPL token account is not a usable USDC balance.
    if (!r.success || !r.data.value || r.data.value.data.parsed.type !== "account") return null;
    const info = r.data.value.data.parsed.info;
    return { mint: info.mint, owner: info.owner, amount: BigInt(info.tokenAmount.amount), state: info.state };
  }

  async getAddressLookupTable(address: string): Promise<string[] | null> {
    const r = z
      .object({ value: z.object({ owner: z.string(), data: z.tuple([z.string(), z.literal("base64")]) }).nullable() })
      .safeParse(await this.call("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]));
    if (!r.success) throw new RpcError("malformed");
    if (!r.data.value || r.data.value.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM) return null;
    return parseLookupTableData(Buffer.from(r.data.value.data[0], "base64"));
  }

  async sendTransaction(signedTransactionBase64: string): Promise<string> {
    const r = z
      .string()
      .regex(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/)
      .safeParse(await this.call("sendTransaction", [signedTransactionBase64, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]));
    if (!r.success) throw new RpcError("malformed");
    return r.data;
  }
}
