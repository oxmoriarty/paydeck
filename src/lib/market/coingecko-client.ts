import { z } from "zod";

/**
 * Typed CoinGecko adapter. Server side only (callers must not import it into client components).
 * Endpoints verified against https://docs.coingecko.com on 2026-12-10, see COINGECKO_INTEGRATION.md
 * and DECISIONS.md D-01. Plan access for the user's key is NOT verified.
 */

export type CoinGeckoErrorCode =
  | "not_configured"
  | "plan_restricted"
  | "rate_limited"
  | "unauthorized"
  | "unavailable"
  | "malformed";

export class CoinGeckoError extends Error {
  constructor(
    readonly code: CoinGeckoErrorCode,
    readonly status?: number,
  ) {
    super(`coingecko_${code}`);
  }
}

export interface CoinGeckoConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface CoinGeckoDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const MAX_RETRY_AFTER_MS = 10_000;

const nullableString = z.string().nullable().optional();

const tokenAttributes = z.object({
  address: z.string(),
  name: z.string().nullish(),
  symbol: z.string().nullish(),
  decimals: z.number().int().nullish(),
  coingecko_coin_id: nullableString,
});

const relationship = z.object({ data: z.object({ id: z.string() }).nullish() }).nullish();

const poolSchema = z.object({
  id: z.string(),
  attributes: z.object({
    address: z.string(),
    name: z.string().nullish(),
    base_token_price_usd: nullableString,
    quote_token_price_usd: nullableString,
    reserve_in_usd: nullableString,
    volume_usd: z.object({ h24: nullableString }).nullish(),
  }),
  relationships: z.object({ base_token: relationship, quote_token: relationship }).nullish(),
});

export const poolsResponseSchema = z.object({
  data: z.array(poolSchema),
  included: z
    .array(z.object({ id: z.string(), type: z.string(), attributes: z.record(z.string(), z.unknown()).optional() }))
    .optional(),
});

export type PoolsResponse = z.infer<typeof poolsResponseSchema>;
export type PoolItem = z.infer<typeof poolSchema>;

export function includedTokens(res: PoolsResponse): Map<string, z.infer<typeof tokenAttributes>[]> {
  const out = new Map<string, z.infer<typeof tokenAttributes>[]>();
  for (const item of res.included ?? []) {
    if (item.type !== "token") continue;
    const parsed = tokenAttributes.safeParse(item.attributes);
    if (!parsed.success) continue;
    const list = out.get(item.id) ?? [];
    list.push(parsed.data);
    out.set(item.id, list);
  }
  return out;
}

const exchangeRatesSchema = z.object({
  rates: z.record(z.string(), z.object({ value: z.number(), type: z.string().optional() })),
});
export type ExchangeRates = z.infer<typeof exchangeRatesSchema>;

export class CoinGeckoClient {
  private fetchImpl: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private random: () => number;

  constructor(
    private config: CoinGeckoConfig,
    deps: CoinGeckoDeps = {},
  ) {
    this.fetchImpl = deps.fetch ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = deps.random ?? Math.random;
  }

  private headers(): Record<string, string> {
    const pro = new URL(this.config.baseUrl).hostname.startsWith("pro-api.");
    return { accept: "application/json", [pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: this.config.apiKey };
  }

  private async get<T>(path: string, query: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    const url = new URL(this.config.baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const maxRetries = this.config.maxRetries ?? 2;

    for (let attempt = 0; ; attempt++) {
      let status: number | undefined;
      let retryAfterMs: number | undefined;
      try {
        const res = await this.fetchImpl(url, {
          headers: this.headers(),
          signal: AbortSignal.timeout(this.config.timeoutMs ?? 8000),
          cache: "no-store",
        });
        status = res.status;
        if (res.ok) {
          const parsed = schema.safeParse(await res.json().catch(() => undefined));
          if (!parsed.success) throw new CoinGeckoError("malformed", status);
          return parsed.data;
        }
        if (status === 401) throw new CoinGeckoError("unauthorized", status);
        if (status === 403) throw new CoinGeckoError("plan_restricted", status);
        if (status === 429) {
          const header = Number(res.headers.get("retry-after"));
          retryAfterMs = Number.isFinite(header) && header > 0 ? header * 1000 : undefined;
        } else if (status < 500) {
          // 10005 plan restricted may arrive with 4xx other than 403; treat other 4xx as unavailable.
          const body = (await res.json().catch(() => null)) as { status?: { error_code?: number } } | null;
          if (body?.status?.error_code === 10005) throw new CoinGeckoError("plan_restricted", status);
          throw new CoinGeckoError("unavailable", status);
        }
      } catch (e) {
        if (e instanceof CoinGeckoError) throw e;
        // network error or timeout: retryable
      }
      if (attempt >= maxRetries || (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS)) {
        throw new CoinGeckoError(status === 429 ? "rate_limited" : "unavailable", status);
      }
      const backoff = Math.min(250 * 2 ** attempt, 2000) * (0.5 + this.random() * 0.5);
      await this.sleep(retryAfterMs ?? backoff);
    }
  }

  /** GET /onchain/networks/solana/tokens/{mint}/pools (Top Pools by Token Address). */
  tokenPools(mint: string): Promise<PoolsResponse> {
    return this.get(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools`,
      { include: "base_token,quote_token", sort: "h24_volume_usd_liquidity_desc" },
      poolsResponseSchema,
    );
  }

  /** GET /onchain/networks/solana/pools (Top Pools by Network), used for discovery. */
  topSolanaPools(page = 1): Promise<PoolsResponse> {
    return this.get(
      "/onchain/networks/solana/pools",
      { include: "base_token,quote_token", page: String(page) },
      poolsResponseSchema,
    );
  }

  /** GET /exchange_rates (BTC-to-currency). Values are BTC-denominated. */
  exchangeRates(): Promise<ExchangeRates> {
    return this.get("/exchange_rates", {}, exchangeRatesSchema);
  }
}
