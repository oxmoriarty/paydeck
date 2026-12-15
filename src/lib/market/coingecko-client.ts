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
  /** CoinGecko answered 400, 404 or 422 for the request (typically an unknown or invalid address). Not an outage. */
  | "rejected"
  | "malformed";

/** How a call failed, for logs. timeout and network are retried, http_status and schema_invalid are not. */
export type CoinGeckoErrorKind = "timeout" | "http_status" | "schema_invalid" | "network";

/** Safe diagnostics: the endpoint template (never the addresses or the key) and how many addresses were requested. */
export interface CoinGeckoErrorDetail {
  endpoint?: string;
  kind?: CoinGeckoErrorKind;
  addresses?: number;
}

export class CoinGeckoError extends Error {
  constructor(
    readonly code: CoinGeckoErrorCode,
    readonly status?: number,
    readonly detail: CoinGeckoErrorDetail = {},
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
  image_url: nullableString,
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

/** Documented per-request address limits (Analyst plan or above), https://docs.coingecko.com/reference/onchain-simple-price and /tokens-data-contract-addresses. */
export const PRICE_BATCH_MAX = 100;
export const TOKENS_MULTI_BATCH_MAX = 50;

/** CoinGecko omits unknown addresses, and may send null for a missing value. Entries that are not strings are dropped, never fatal. */
const stringMap = z
  .record(z.string(), z.unknown())
  .nullish()
  .transform((m) => Object.fromEntries(Object.entries(m ?? {}).filter((e): e is [string, string] => typeof e[1] === "string")));
const simplePriceSchema = z.object({
  data: z.object({ attributes: z.object({ token_prices: stringMap, total_reserve_in_usd: stringMap, h24_price_change_percentage: stringMap }).nullish() }).nullish(),
});
export interface TokenPrices {
  /** USD price keyed by mint. Addresses CoinGecko does not know are absent. */
  prices: Record<string, string>;
  reserves: Record<string, string>;
  /** 24 hour price change in percent (signed decimal text) keyed by mint. Absent for mints CoinGecko sent no change for. */
  changes?: Record<string, string>;
}

/** Documented limit is 515 addresses per request (https://docs.coingecko.com/reference/simple-token-price). We stay at 100, the same as the onchain price call, to keep the URL short. */
export const FIAT_PRICE_BATCH_MAX = 100;

/** Plain decimal text for a JSON number (never exponent form), or null when it is not a positive finite number. */
function plainDecimalText(n: unknown): string | null {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n >= 1e21) return null;
  const text = String(n);
  return text.includes("e") ? n.toFixed(20) : text;
}

/**
 * /simple/token_price response: { [mint]: { [currency]: number, last_updated_at: number } }. CoinGecko omits
 * unknown addresses and may omit a currency. Anything that is not a positive number is dropped, never fatal.
 */
const fiatPriceSchema = z.record(z.string(), z.unknown()).transform((m) => {
  const out: Record<string, Record<string, string>> = {};
  for (const [mint, entry] of Object.entries(m)) {
    if (typeof entry !== "object" || entry === null) continue;
    const prices: Record<string, string> = {};
    for (const [cur, v] of Object.entries(entry)) {
      if (cur === "last_updated_at" || cur.includes("_")) continue;
      const text = plainDecimalText(v);
      if (text) prices[cur.toLowerCase()] = text;
    }
    if (Object.keys(prices).length > 0) out[mint] = prices;
  }
  return out;
});
/** Direct token prices in fiat currencies, keyed by mint then lowercase currency code. Values are plain decimal text. */
export type FiatTokenPrices = Record<string, Record<string, string>>;

const tokensMultiSchema = z.object({
  data: z.array(z.object({ id: z.string(), type: z.string().optional(), attributes: z.record(z.string(), z.unknown()).nullish() })).nullish(),
});
export type TokenMeta = z.infer<typeof tokenAttributes>;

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

  private async get<T>(path: string, query: Record<string, string>, schema: z.ZodType<T>, endpoint: string, addresses?: number): Promise<T> {
    const url = new URL(this.config.baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const maxRetries = this.config.maxRetries ?? 2;

    for (let attempt = 0; ; attempt++) {
      let status: number | undefined;
      let retryAfterMs: number | undefined;
      let kind: CoinGeckoErrorKind = "network";
      const fail = (code: CoinGeckoErrorCode, k: CoinGeckoErrorKind = kind) => new CoinGeckoError(code, status, { endpoint, kind: k, addresses });
      try {
        const res = await this.fetchImpl(url, {
          headers: this.headers(),
          signal: AbortSignal.timeout(this.config.timeoutMs ?? 8000),
          cache: "no-store",
        });
        status = res.status;
        if (res.ok) {
          const parsed = schema.safeParse(await res.json().catch(() => undefined));
          if (!parsed.success) throw fail("malformed", "schema_invalid");
          return parsed.data;
        }
        kind = "http_status";
        if (status === 401) throw fail("unauthorized");
        if (status === 403) throw fail("plan_restricted");
        if (status === 429) {
          const header = Number(res.headers.get("retry-after"));
          retryAfterMs = Number.isFinite(header) && header > 0 ? header * 1000 : undefined;
        } else if (status < 500) {
          // 10005 plan restricted may arrive with 4xx other than 403; treat other 4xx as unavailable.
          const body = (await res.json().catch(() => null)) as { status?: { error_code?: number } } | null;
          if (body?.status?.error_code === 10005) throw fail("plan_restricted");
          // 400, 404 and 422 mean this request was refused (unknown or invalid address), not that CoinGecko is down.
          throw fail(status === 400 || status === 404 || status === 422 ? "rejected" : "unavailable");
        }
      } catch (e) {
        if (e instanceof CoinGeckoError) throw e;
        // network error or timeout: retryable
        if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) kind = "timeout";
      }
      if (attempt >= maxRetries || (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS)) {
        throw fail(status === 429 ? "rate_limited" : "unavailable");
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
      "/onchain/networks/solana/tokens/{mint}/pools",
      1,
    );
  }

  /**
   * GET /onchain/simple/networks/solana/token_price/{addresses}: USD prices for up to PRICE_BATCH_MAX
   * mints in one call, with the 24 hour price change (include_24hr_price_change, response field
   * h24_price_change_percentage) in the same call. One credit-counted request per call regardless of address count is NOT verified.
   */
  async tokenPrices(mints: string[]): Promise<TokenPrices> {
    if (mints.length === 0) return { prices: {}, reserves: {} };
    if (mints.length > PRICE_BATCH_MAX) throw new RangeError("batch_too_large");
    const path = `/onchain/simple/networks/solana/token_price/${mints.map(encodeURIComponent).join(",")}`;
    const endpoint = "/onchain/simple/networks/solana/token_price/{addresses}";
    const base = { include_total_reserve_in_usd: "true" };
    let res: z.infer<typeof simplePriceSchema>;
    try {
      res = await this.get(path, { ...base, include_24hr_price_change: "true" }, simplePriceSchema, endpoint, mints.length);
    } catch (e) {
      // The 24 hour change is optional. If CoinGecko refuses the request or its body does not parse with it,
      // ask again for prices alone so the change can never hide a token.
      if (!(e instanceof CoinGeckoError) || (e.code !== "rejected" && e.code !== "malformed")) throw e;
      res = await this.get(path, base, simplePriceSchema, endpoint, mints.length);
    }
    const attrs = res.data?.attributes;
    return { prices: attrs?.token_prices ?? {}, reserves: attrs?.total_reserve_in_usd ?? {}, changes: attrs?.h24_price_change_percentage ?? {} };
  }

  /**
   * GET /simple/token_price/solana: the CoinGecko price of up to FIAT_PRICE_BATCH_MAX mints directly in the
   * requested fiat currencies (D-51). Only tokens CoinGecko lists as a coin are answered, the rest are absent.
   * The keyless tier accepts one address per call and answers 400 for more, which callers treat as "no direct price".
   */
  async fiatTokenPrices(mints: string[], currencies: readonly string[]): Promise<FiatTokenPrices> {
    if (mints.length === 0 || currencies.length === 0) return {};
    if (mints.length > FIAT_PRICE_BATCH_MAX) throw new RangeError("batch_too_large");
    return this.get(
      "/simple/token_price/solana",
      { contract_addresses: mints.join(","), vs_currencies: currencies.map((c) => c.toLowerCase()).join(","), include_last_updated_at: "true", precision: "full" },
      fiatPriceSchema,
      "/simple/token_price/{platform_id}",
      mints.length,
    );
  }

  /** GET /onchain/networks/solana/tokens/multi/{addresses}: identity for up to TOKENS_MULTI_BATCH_MAX mints. */
  async tokensMulti(mints: string[]): Promise<TokenMeta[]> {
    if (mints.length === 0) return [];
    if (mints.length > TOKENS_MULTI_BATCH_MAX) throw new RangeError("batch_too_large");
    const res = await this.get(`/onchain/networks/solana/tokens/multi/${mints.map(encodeURIComponent).join(",")}`, {}, tokensMultiSchema, "/onchain/networks/solana/tokens/multi/{addresses}", mints.length);
    const out: TokenMeta[] = [];
    for (const item of res.data ?? []) {
      const parsed = tokenAttributes.safeParse(item.attributes);
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  /**
   * GET /onchain/search/pools (Search Pools & Tokens): pools whose token name, symbol, token address
   * or pool address matches `query`, restricted to Solana. Up to 20 pools per page, page 1 only.
   * Credit cost per call is NOT verified. Docs: https://docs.coingecko.com/reference/search-pools
   */
  searchPools(query: string): Promise<PoolsResponse> {
    return this.get("/onchain/search/pools", { query, network: "solana", include: "base_token,quote_token", page: "1" }, poolsResponseSchema, "/onchain/search/pools");
  }

  /** GET /exchange_rates (BTC-to-currency). Values are BTC-denominated. */
  exchangeRates(): Promise<ExchangeRates> {
    return this.get("/exchange_rates", {}, exchangeRatesSchema, "/exchange_rates");
  }
}
