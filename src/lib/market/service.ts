import { CoinGeckoClient, CoinGeckoError } from "./coingecko-client";
import { evaluateEligibility, type EligibilityInput, type RouteCheck } from "./eligibility";
import { FxUnavailableError, usdRatesFrom, type UsdRates } from "./fx";
import { TtlCache, USABLE_MAX_MS, FRESH_MAX_MS } from "./freshness";
import { buildSnapshot, type MarketSnapshot } from "./snapshot";
import { applyTransferFeePolicy, inspectMint, type MintInspection, type ParsedAccountInfo } from "../solana/mint-policy";

export const MINT_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface MarketServiceDeps {
  client: Pick<CoinGeckoClient, "tokenPools" | "exchangeRates">;
  fetchMints: (mints: string[]) => Promise<(ParsedAccountInfo | null)[]>;
  now?: () => number;
  /** TOKEN_2022_TRANSFER_FEE_SUPPORT. Default off: tokens with a transfer fee are rejected as unsupported. */
  transferFeeSupport?: boolean;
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
