import { CoinGeckoClient, CoinGeckoError, FIAT_PRICE_BATCH_MAX, PRICE_BATCH_MAX, TOKENS_MULTI_BATCH_MAX } from "./coingecko-client";
import { evaluateEligibility, type EligibilityInput, type RouteCheck } from "./eligibility";
import { DIRECT_FIAT, FxUnavailableError, usdRatesFrom, type Fiat, type UsdRates } from "./fx";
import { TtlCache, USABLE_MAX_MS, FRESH_MAX_MS } from "./freshness";
import { safeTokenImageUrl } from "./token-image";
import { parseChangePct } from "./change";
import { parseDecimal } from "./decimal";
import { buildSnapshot, SOLANA_NETWORK, type MarketSnapshot } from "./snapshot";
import { applyTransferFeePolicy, inspectMint, type MintInspection, type ParsedAccountInfo } from "../solana/mint-policy";

export const MINT_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface MarketServiceDeps {
  client: Pick<CoinGeckoClient, "tokenPools" | "exchangeRates"> & Partial<Pick<CoinGeckoClient, "tokenPrices" | "tokensMulti" | "searchPools" | "fiatTokenPrices">>;
  fetchMints: (mints: string[]) => Promise<(ParsedAccountInfo | null)[]>;
  now?: () => number;
  /** TOKEN_2022_TRANSFER_FEE_SUPPORT. Default off: tokens with a transfer fee are rejected as unsupported. */
  transferFeeSupport?: boolean;
}

/** What CoinGecko says a token is called and looks like. Missing values stay null. */
export interface TokenIdentity {
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
}

const IDENTITY_HIT_TTL_MS = 6 * 60 * 60 * 1000;
const IDENTITY_MISS_TTL_MS = 60 * 1000;

/** Snapshots by mint. `failure` is the last CoinGecko error that made entries null, for logs only. */
export class SnapshotBatch extends Map<string, MarketSnapshot | null> {
  failure?: CoinGeckoError;
}

/** Payment specific inputs to the eligibility rules. */
export type PaymentContext = Pick<EligibilityInput, "spendableBaseUnits" | "frozenBaseUnits" | "minimumUsdcBaseUnits">;

/**
 * Orchestrates CoinGecko (market data), Solana RPC (mint inspection only) and the pure rules.
 * There is intentionally no code path that reads prices, liquidity or volume from any other source.
 * Cache TTLs are conservative operating choices, NOT documented CoinGecko update cadences: the
 * cadence text did not render in the docs fetched on 2026-12-10 (see HANDOFF.md).
 */
export class MarketService {
  private now: () => number;
  private markets: TtlCache<MarketSnapshot>;
  private rates: TtlCache<UsdRates>;
  private mints: TtlCache<MintInspection>;
  private identities = new Map<string, { value: TokenIdentity | null; until: number }>();

  constructor(private deps: MarketServiceDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.markets = new TtlCache(this.now);
    this.rates = new TtlCache(this.now, 2);
    this.mints = new TtlCache(this.now);
  }

  /** Returns a snapshot no older than maxAgeMs, refreshing if needed (negative maxAgeMs always refetches). Falls back to cache only while usable. */
  private async marketFor(mint: string, maxAgeMs: number, fallbackMaxAgeMs = USABLE_MAX_MS): Promise<MarketSnapshot | null> {
    const hit = this.markets.get(mint);
    if (hit && maxAgeMs >= 0 && hit.ageMs <= maxAgeMs) return hit.value;
    try {
      const res = await this.deps.client.tokenPools(mint);
      const snap = buildSnapshot(mint, res, this.now(), "/onchain/networks/solana/tokens/{mint}/pools");
      this.markets.set(mint, snap, snap.fetchedAt);
      return snap;
    } catch (e) {
      if (!(e instanceof CoinGeckoError)) throw e;
      return hit && hit.ageMs <= fallbackMaxAgeMs ? hit.value : null;
    }
  }

  /** CoinGecko snapshot no older than maxAgeMs. Null when CoinGecko is unreachable and no cache within the usable window exists. */
  snapshot(mint: string, maxAgeMs: number): Promise<MarketSnapshot | null> {
    return this.marketFor(mint, maxAgeMs);
  }

  /**
   * Portfolio pricing in batches (no cache, so every load is fresh). Prices come from the multi
   * address price endpoint (100 mints per call). Identity is fetched only for mints that have a
   * positive price (50 per call), so spam tokens cost nothing beyond the price call. A null entry means
   * a CoinGecko call that covered that mint failed. A mint CoinGecko does not know gets a snapshot with
   * hasPool false (not indexed), which is not a failure.
   */
  async batchSnapshots(mints: string[]): Promise<Map<string, MarketSnapshot | null>> {
    const out = new SnapshotBatch();
    const unique = [...new Set(mints)];
    const { tokenPrices, tokensMulti } = this.deps.client;
    if (!tokenPrices || !tokensMulti) throw new Error("batch_pricing_not_configured");
    const prices = new Map<string, { price: string; reserve: string | null; change: string | null }>();
    // A request CoinGecko refuses (400, 404, 422, or a body that does not parse) is split so one bad or
    // unknown address only loses itself. A single refused address is simply unknown. Any other failure
    // (outage, rate limit, auth, plan) covers the whole chunk and marks it failed.
    const refused = (e: CoinGeckoError) => e.code === "rejected" || e.code === "malformed";
    let answered = false;
    let lastRefusal: CoinGeckoError | undefined;
    const priceChunk = async (chunk: string[]): Promise<void> => {
      try {
        const res = await tokenPrices.call(this.deps.client, chunk);
        answered = true;
        for (const m of chunk) if (m in res.prices) prices.set(m, { price: res.prices[m], reserve: res.reserves[m] ?? null, change: res.changes?.[m] ?? null });
      } catch (e) {
        if (!(e instanceof CoinGeckoError)) throw e;
        if (!refused(e)) {
          out.failure = e;
          for (const m of chunk) out.set(m, null);
        } else if (chunk.length > 1) {
          const mid = Math.ceil(chunk.length / 2);
          await priceChunk(chunk.slice(0, mid));
          await priceChunk(chunk.slice(mid));
        } else if (e.status !== 404) {
          // 404 means this address is not known. Other refusals (400, 422, unparsable body) can be systematic.
          lastRefusal = e;
        }
      }
    };
    for (let i = 0; i < unique.length; i += PRICE_BATCH_MAX) await priceChunk(unique.slice(i, i + PRICE_BATCH_MAX));
    // CoinGecko refused every request with something other than not found and never answered one: that is a pricing failure, not a wallet of unknown tokens.
    if (!answered && lastRefusal && unique.length > 0) {
      out.failure = lastRefusal;
      for (const m of unique) out.set(m, null);
    }
    const priced = unique.filter((m) => {
      if (out.has(m)) return false;
      const p = prices.get(m);
      return p && (parseDecimal(p.price) ?? 0n) > 0n;
    });
    const meta = new Map<string, Awaited<ReturnType<CoinGeckoClient["tokensMulti"]>>[number]>();
    const metaChunk = async (chunk: string[]): Promise<void> => {
      try {
        for (const t of await tokensMulti.call(this.deps.client, chunk)) meta.set(t.address, t);
      } catch (e) {
        if (!(e instanceof CoinGeckoError)) throw e;
        if (!refused(e)) {
          out.failure = e;
          for (const m of chunk) out.set(m, null);
        } else if (chunk.length > 1) {
          const mid = Math.ceil(chunk.length / 2);
          await metaChunk(chunk.slice(0, mid));
          await metaChunk(chunk.slice(mid));
        }
      }
    };
    for (let i = 0; i < priced.length; i += TOKENS_MULTI_BATCH_MAX) await metaChunk(priced.slice(i, i + TOKENS_MULTI_BATCH_MAX));
    const fetchedAt = this.now();
    for (const m of unique) {
      if (out.has(m)) continue;
      const p = prices.get(m);
      const t = meta.get(m);
      const price = p ? parseDecimal(p.price) : null;
      const reserve = p?.reserve ? parseDecimal(p.reserve) : null;
      out.set(m, {
        mint: m,
        coingeckoId: t?.coingecko_coin_id || null,
        mappingAmbiguous: false,
        symbol: t?.symbol ?? null,
        name: t?.name ?? null,
        decimals: t?.decimals ?? null,
        imageUrl: safeTokenImageUrl(t?.image_url),
        priceUsd: price,
        change24hPct: parseChangePct(p?.change),
        poolAddress: null,
        liquidityUsd: reserve,
        volume24hUsd: null,
        hasPool: p !== undefined && reserve !== null && reserve > 0n,
        malformed: p !== undefined && price === null,
        fetchedAt,
        endpoint: `/onchain/simple/networks/${SOLANA_NETWORK}/token_price/{addresses}`,
      });
    }
    await this.attachFiatPrices(out);
    return out;
  }

  /**
   * D-51: asks CoinGecko for each priced mint's price directly in NGN and EUR (/simple/token_price/solana) and
   * stores it on the snapshot as fiatPrices. Best effort: a failed or refused call, or a mint CoinGecko does not
   * list as a coin, leaves the snapshot without a direct price and the caller converts the USD price instead.
   * A refused request is not split (the keyless tier refuses more than one address), so it costs one call.
   * Never throws on a CoinGecko failure and never changes priceUsd.
   */
  async attachFiatPrices(snaps: Map<string, MarketSnapshot | null>): Promise<void> {
    const { fiatTokenPrices } = this.deps.client;
    if (!fiatTokenPrices) return;
    const mints = [...snaps].filter(([, s]) => s && s.hasPool && s.priceUsd !== null && s.priceUsd > 0n).map(([m]) => m);
    for (let i = 0; i < mints.length; i += FIAT_PRICE_BATCH_MAX) {
      const chunk = mints.slice(i, i + FIAT_PRICE_BATCH_MAX);
      let res: Awaited<ReturnType<CoinGeckoClient["fiatTokenPrices"]>>;
      try {
        res = await fiatTokenPrices.call(this.deps.client, chunk, DIRECT_FIAT);
      } catch (e) {
        if (e instanceof CoinGeckoError) continue;
        throw e;
      }
      const at = this.now();
      for (const m of chunk) {
        const snap = snaps.get(m);
        const row = res[m];
        if (!snap || !row) continue;
        const fiatPrices: Partial<Record<Fiat, bigint>> = {};
        for (const cur of DIRECT_FIAT) {
          const v = parseDecimal(row[cur.toLowerCase()]);
          if (v !== null && v > 0n) fiatPrices[cur] = v;
        }
        if (Object.keys(fiatPrices).length > 0) snaps.set(m, { ...snap, fiatPrices, fiatFetchedAt: at });
      }
    }
  }

  /** CoinGecko logo URL of one mint from the token info endpoint (tokens/multi), or null when unknown or unavailable. */
  async tokenImage(mint: string): Promise<string | null> {
    const { tokensMulti } = this.deps.client;
    if (!tokensMulti) return null;
    try {
      const t = (await tokensMulti.call(this.deps.client, [mint])).find((x) => x.address === mint);
      return safeTokenImageUrl(t?.image_url);
    } catch (e) {
      if (e instanceof CoinGeckoError) return null;
      throw e;
    }
  }

  /**
   * CoinGecko name, symbol and logo of several mints with one token info call (tokens/multi, 50 mints per call).
   * Answers are cached in this process (a hit for hours, a miss for a minute), so a repeat load makes no call.
   * A null entry means unknown or CoinGecko unavailable. Never throws on a CoinGecko failure.
   */
  async tokenIdentities(mints: string[]): Promise<Map<string, TokenIdentity | null>> {
    const out = new Map<string, TokenIdentity | null>();
    const missing: string[] = [];
    for (const m of new Set(mints)) {
      const hit = this.identities.get(m);
      if (hit && hit.until > this.now()) out.set(m, hit.value);
      else missing.push(m);
    }
    const { tokensMulti } = this.deps.client;
    for (let i = 0; i < missing.length; i += TOKENS_MULTI_BATCH_MAX) {
      const chunk = missing.slice(i, i + TOKENS_MULTI_BATCH_MAX);
      let found: Awaited<ReturnType<CoinGeckoClient["tokensMulti"]>> = [];
      try {
        if (tokensMulti) found = await tokensMulti.call(this.deps.client, chunk);
      } catch (e) {
        if (!(e instanceof CoinGeckoError)) throw e;
      }
      for (const m of chunk) {
        const t = found.find((x) => x.address === m);
        const value = t ? { symbol: t.symbol ?? null, name: t.name ?? null, imageUrl: safeTokenImageUrl(t.image_url) } : null;
        this.identities.set(m, { value, until: this.now() + (value ? IDENTITY_HIT_TTL_MS : IDENTITY_MISS_TTL_MS) });
        out.set(m, value);
      }
    }
    return out;
  }

  /** CoinGecko name or symbol search (Solana pools). Throws CoinGeckoError on provider failure. */
  async searchPools(query: string) {
    const { searchPools } = this.deps.client;
    if (!searchPools) throw new Error("search_not_configured");
    return searchPools.call(this.deps.client, query);
  }

  /** RPC mint inspection (program, decimals, extensions). A null entry means the RPC read failed. */
  inspectMints(mints: string[], forceFresh = false): Promise<Map<string, MintInspection | null>> {
    return this.inspect(mints, forceFresh);
  }

  private async inspect(mints: string[], forceFresh: boolean): Promise<Map<string, MintInspection | null>> {
    const out = new Map<string, MintInspection | null>();
    const missing: string[] = [];
    for (const m of mints) {
      const hit = this.mints.get(m);
      if (hit && !forceFresh && hit.ageMs <= USABLE_MAX_MS) out.set(m, hit.value);
      else missing.push(m);
    }
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      try {
        const accounts = await this.deps.fetchMints(chunk);
        chunk.forEach((m, idx) => {
          const r = applyTransferFeePolicy(inspectMint(accounts[idx]), this.deps.transferFeeSupport === true);
          this.mints.set(m, r);
          out.set(m, r);
        });
      } catch {
        for (const m of chunk) out.set(m, null);
      }
    }
    return out;
  }

  /** Payment size aware check. Always refetches market data and mint state (recheck at payment time). */
  async checkEligibility(mint: string, amountBaseUnits: bigint, route?: RouteCheck, payment: PaymentContext = {}) {
    if (!MINT_PATTERN.test(mint)) throw new RangeError("invalid_mint");
    // Refresh before payment. If CoinGecko cannot be reached, only data that is still fresh (<= 2 min) may stand in.
    const market = await this.marketFor(mint, -1, FRESH_MAX_MS);
    const inspection = (await this.inspect([mint], true)).get(mint) ?? null;
    const result = evaluateEligibility({ market, mint: inspection, now: this.now(), amountBaseUnits, route, ...payment });
    return { mint, market, inspection, result };
  }

  /** D-07 conversion rates. Throws FxUnavailableError when no usable rates exist. */
  async usdRates(): Promise<UsdRates> {
    const hit = this.rates.get("usd");
    if (hit && hit.ageMs <= FRESH_MAX_MS) return hit.value;
    try {
      const rates = usdRatesFrom(await this.deps.client.exchangeRates(), this.now());
      this.rates.set("usd", rates, rates.fetchedAt);
      return rates;
    } catch (e) {
      if (e instanceof FxUnavailableError) throw e;
      if (!(e instanceof CoinGeckoError)) throw e;
      if (hit && hit.ageMs <= USABLE_MAX_MS) return hit.value;
      throw new FxUnavailableError("stale");
    }
  }
}
