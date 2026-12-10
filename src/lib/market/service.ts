import { CoinGeckoClient, CoinGeckoError } from "./coingecko-client";
import { evaluateEligibility, type EligibilityResult, type RouteCheck } from "./eligibility";
import { FxUnavailableError, usdRatesFrom, type UsdRates } from "./fx";
import { TtlCache, USABLE_MAX_MS, FRESH_MAX_MS } from "./freshness";
import { buildSnapshot, snapshotsFromPools, type MarketSnapshot } from "./snapshot";
import { inspectMint, type MintInspection, type ParsedAccountInfo } from "../solana/mint-policy";

export const MINT_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface MarketServiceDeps {
  client: Pick<CoinGeckoClient, "tokenPools" | "topSolanaPools" | "exchangeRates">;
  fetchMints: (mints: string[]) => Promise<(ParsedAccountInfo | null)[]>;
  now?: () => number;
}

export interface TokenView {
  mint: string;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  priceUsd: string | null;
  eligibility: EligibilityResult;
  /** Seconds since CoinGecko data was fetched. */
  marketAgeSeconds: number | null;
}

export interface TokenListResult {
  tokens: TokenView[];
  freshness: { fetchedAt: string | null; ageSeconds: number | null; source: "coingecko"; endpoint: string };
  unavailable: boolean;
}

/**
 * Orchestrates CoinGecko (market data), Solana RPC (mint inspection only) and the pure rules.
 * There is intentionally no code path that reads prices, liquidity or volume from any other source.
 * Cache TTLs are conservative operating choices, NOT documented CoinGecko update cadences: the
 * cadence text did not render in the docs fetched on 2026-12-10 (see HANDOFF.md).
 */
export class MarketService {
  private now: () => number;
  private markets: TtlCache<MarketSnapshot>;
  private discovery: TtlCache<MarketSnapshot[]>;
  private rates: TtlCache<UsdRates>;
  private mints: TtlCache<MintInspection>;

  constructor(private deps: MarketServiceDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.markets = new TtlCache(this.now);
    this.discovery = new TtlCache(this.now, 10);
    this.rates = new TtlCache(this.now, 2);
    this.mints = new TtlCache(this.now);
  }

  /** Returns a snapshot no older than maxAgeMs, refreshing if needed (negative maxAgeMs always refetches). Falls back to cache only while usable. */
  private async marketFor(mint: string, maxAgeMs: number): Promise<MarketSnapshot | null> {
    const hit = this.markets.get(mint);
    if (hit && maxAgeMs >= 0 && hit.ageMs <= maxAgeMs) return hit.value;
    try {
      const res = await this.deps.client.tokenPools(mint);
      const snap = buildSnapshot(mint, res, this.now(), "/onchain/networks/solana/tokens/{mint}/pools");
      this.markets.set(mint, snap, snap.fetchedAt);
      return snap;
    } catch (e) {
      if (!(e instanceof CoinGeckoError)) throw e;
      return hit && hit.ageMs <= USABLE_MAX_MS ? hit.value : null;
    }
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
          const r = inspectMint(accounts[idx]);
          this.mints.set(m, r);
          out.set(m, r);
        });
      } catch {
        for (const m of chunk) out.set(m, null);
      }
    }
    return out;
  }

  async listTokens(): Promise<TokenListResult> {
    const endpoint = "/onchain/networks/solana/pools";
    let snaps: MarketSnapshot[] | null = null;
    const hit = this.discovery.get("top");
    if (hit && hit.ageMs <= FRESH_MAX_MS) snaps = hit.value;
    else {
      try {
        const res = await this.deps.client.topSolanaPools(1);
        snaps = snapshotsFromPools(res, this.now(), endpoint);
        this.discovery.set("top", snaps);
      } catch (e) {
        if (!(e instanceof CoinGeckoError)) throw e;
        if (hit && hit.ageMs <= USABLE_MAX_MS) snaps = hit.value;
      }
    }
    if (!snaps) return { tokens: [], freshness: { fetchedAt: null, ageSeconds: null, source: "coingecko", endpoint }, unavailable: true };

    const inspections = await this.inspect(snaps.map((s) => s.mint), false);
    const now = this.now();
    const tokens = snaps.map((s) => ({
      mint: s.mint,
      symbol: s.symbol,
      name: s.name,
      decimals: s.decimals,
      priceUsd: s.priceUsd === null ? null : toPlain(s.priceUsd),
      eligibility: evaluateEligibility({ market: s, mint: inspections.get(s.mint) ?? null, now }),
      marketAgeSeconds: Math.floor((now - s.fetchedAt) / 1000),
    }));
    const fetchedAt = Math.min(...snaps.map((s) => s.fetchedAt));
    return {
      tokens,
      freshness: { fetchedAt: new Date(fetchedAt).toISOString(), ageSeconds: Math.floor((now - fetchedAt) / 1000), source: "coingecko", endpoint },
      unavailable: false,
    };
  }

  /** Payment size aware check. Always refetches market data and mint state (recheck at payment time). */
  async checkEligibility(mint: string, amountBaseUnits: bigint, route?: RouteCheck) {
    if (!MINT_PATTERN.test(mint)) throw new RangeError("invalid_mint");
    const market = await this.marketFor(mint, -1);
    const inspection = (await this.inspect([mint], true)).get(mint) ?? null;
    const result = evaluateEligibility({ market, mint: inspection, now: this.now(), amountBaseUnits, route });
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

function toPlain(d: bigint): string {
  const s = d.toString().padStart(19, "0");
  const whole = s.slice(0, -18);
  const frac = s.slice(-18).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
