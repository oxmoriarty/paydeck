import bs58 from "bs58";
import { CURRENCY_EXPONENT } from "../invoices/currency";
import type { MintInspection, MintRejection } from "../solana/mint-policy";
import type { WalletTokenAccount } from "../solana/rpc-token-accounts";
import { FRESH_MAX_MS } from "./config";
import { formatDecimal, fromBaseUnits, mul, type Decimal } from "./decimal";
import { REASON_TEXT } from "./eligibility";
import { classifyAge } from "./freshness";
import { FxUnavailableError, usdToFiat, type Fiat, type UsdRates } from "./fx";
import type { MarketService } from "./service";
import type { MarketSnapshot } from "./snapshot";

/** Ceiling of distinct mints priced per load (bounded provider cost). Wallets can hold unbounded airdropped spam. */
export const MAX_PRICED_MINTS = 300;

/** All of a wallet's accounts for one mint, merged. */
export interface Holding {
  mint: string;
  program: "token" | "token-2022";
  /** Decimals reported by the token accounts. Cross-checked with the mint before use. */
  decimals: number;
  /** Sum over initialized accounts. Only this amount can be spent. */
  spendable: bigint;
  /** Sum over frozen accounts. Never spendable. */
  frozen: bigint;
  accountCount: number;
}

/**
 * Aggregates token accounts per mint. Uninitialized accounts are ignored. A mint whose accounts
 * disagree on decimals or program is dropped entirely rather than guessed at.
 */
export function aggregateHoldings(accounts: WalletTokenAccount[]): Holding[] {
  const byMint = new Map<string, Holding | null>();
  for (const a of accounts) {
    if (a.state === "uninitialized") continue;
    const cur = byMint.get(a.mint);
    if (cur === null) continue;
    if (!cur) {
      byMint.set(a.mint, {
        mint: a.mint,
        program: a.program,
        decimals: a.decimals,
        spendable: a.state === "initialized" ? a.amount : 0n,
        frozen: a.state === "frozen" ? a.amount : 0n,
        accountCount: 1,
      });
      continue;
    }
    if (cur.decimals !== a.decimals || cur.program !== a.program) {
      byMint.set(a.mint, null);
      continue;
    }
    if (a.state === "initialized") cur.spendable += a.amount;
    else cur.frozen += a.amount;
    cur.accountCount += 1;
  }
  return [...byMint.values()].filter((h): h is Holding => h !== null).sort((x, y) => (x.mint < y.mint ? -1 : 1));
}

export type ValuationFailure =
  | "decimals_mismatch"
  | "market_unavailable"
  | "not_indexed"
  | "ambiguous_mapping"
  | "malformed_market"
  | "no_price"
  | "stale_price"
  | "rates_unavailable"
  | "zero_value";

export type Valuation = { ok: true; fiat: Decimal; priceUsd: Decimal } | { ok: false; reason: ValuationFailure };

/**
 * A holding has a reliable valuation only when CoinGecko returns an unambiguous record with a
 * positive price that is not stale, decimals agree between chain and CoinGecko, and the USD to
 * preferred currency rate is usable. Nothing is estimated or defaulted.
 */
export function valueHolding(
  holding: Pick<Holding, "spendable" | "decimals">,
  mintInfo: MintInspection | null,
  market: MarketSnapshot | null,
  rates: UsdRates | null,
  currency: Fiat,
  now: number,
): Valuation {
  if (!mintInfo || mintInfo.decimals === null || mintInfo.decimals !== holding.decimals) return { ok: false, reason: "decimals_mismatch" };
  if (!market) return { ok: false, reason: "market_unavailable" };
  if (market.malformed) return { ok: false, reason: "malformed_market" };
  if (market.mappingAmbiguous) return { ok: false, reason: "ambiguous_mapping" };
  if (!market.hasPool || !market.coingeckoId) return { ok: false, reason: "not_indexed" };
  if (market.decimals !== null && market.decimals !== mintInfo.decimals) return { ok: false, reason: "decimals_mismatch" };
  if (market.priceUsd === null || market.priceUsd === 0n) return { ok: false, reason: "no_price" };
  if (classifyAge(now - market.fetchedAt) === "stale") return { ok: false, reason: "stale_price" };
  if (!rates) return { ok: false, reason: "rates_unavailable" };
  let fiat: Decimal;
  try {
    fiat = usdToFiat(mul(fromBaseUnits(holding.spendable, mintInfo.decimals), market.priceUsd), currency, rates, now);
  } catch (e) {
    if (e instanceof FxUnavailableError) return { ok: false, reason: "rates_unavailable" };
    throw e;
  }
  if (fiat <= 0n) return { ok: false, reason: "zero_value" };
  return { ok: true, fiat, priceUsd: market.priceUsd };
}

export const CURRENCY_SYMBOL: Record<Fiat, string> = { USD: "$", EUR: "\u20ac", NGN: "\u20a6" };

/** Exact base unit formatting with trailing zeros removed and the whole part grouped ("546,000", "1.55"). Display only, never parse. */
export function formatTokenAmount(units: bigint, decimals: number): string {
  const s = units.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/** "$1.55". Truncates toward zero. A positive value below one minor unit shows as "<$0.01". */
export function formatFiat(value: Decimal, currency: Fiat): string {
  const places = CURRENCY_EXPONENT[currency];
  const text = formatDecimal(value, places);
  const [whole, frac] = text.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const symbol = CURRENCY_SYMBOL[currency];
  if (value > 0n && /^0\.0*$/.test(text)) return `<${symbol}0.${"0".repeat(places - 1)}1`;
  return `${symbol}${grouped}${places > 0 ? `.${frac}` : ""}`;
}

export function isValidAddress(input: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input)) return false;
  try {
    return bs58.decode(input).length === 32;
  } catch {
    return false;
  }
}

export interface TokenRow {
  mint: string;
  program: "token" | "token-2022";
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number;
  /** Base units as strings. Spendable excludes frozen. */
  spendableBaseUnits: string;
  frozenBaseUnits: string;
  spendableText: string;
  frozenText: string | null;
  accountCount: number;
  currency: Fiat;
  /** Decimal string in the preferred currency, 6 places. */
  fiatValue: string;
  fiatText: string;
  priceUsd: string;
  marketFetchedAt: string;
  /** Present when the token can never be paid with (unsupported program or extension). Visibility is not payment eligibility. */
  unsupported: { code: MintRejection; message: string }[];
}

export class ProviderUnavailableError extends Error {
  constructor(readonly provider: "rpc" | "coingecko") {
    super(`${provider}_unavailable`);
  }
}

export interface PortfolioDeps {
  market: Pick<MarketService, "snapshot" | "batchSnapshots" | "inspectMints" | "usdRates">;
  fetchTokenAccounts: (owner: string) => Promise<WalletTokenAccount[]>;
  now?: () => number;
}

export interface PortfolioResult {
  currency: Fiat;
  tokens: TokenRow[];
  /** More mints than MAX_PRICED_MINTS were held. The rest were not priced (mint search still finds them). */
  truncated: boolean;
  /** Some mints could not be valued because CoinGecko failed, so they are absent rather than guessed. */
  partial: boolean;
}

export type MintSearchOutcome =
  | "invalid_address"
  | "mint_not_found"
  | "not_a_mint"
  | "unsupported"
  | "not_indexed"
  | "not_held"
  | "frozen_only"
  | "valuation_unavailable"
  | "held";

export interface MintSearchResult {
  outcome: MintSearchOutcome;
  mint: string;
  /** True only for `held`: spendable > 0 and a reliable positive valuation. Anything else cannot be chosen. */
  selectable: boolean;
  /** True when this mint is shown in the portfolio list as well, so the client must not add it twice. */
  inPortfolio: boolean;
  program: "token" | "token-2022" | null;
  reasons: { code: string; message: string }[];
  token: TokenRow | null;
  /** Identity from CoinGecko, available even when the wallet holds none. */
  identity: { symbol: string | null; name: string | null; imageUrl: string | null; decimals: number | null } | null;
  frozenText: string | null;
}

export class PortfolioService {
  private now: () => number;
  constructor(private deps: PortfolioDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  private async accounts(owner: string): Promise<WalletTokenAccount[]> {
    try {
      return await this.deps.fetchTokenAccounts(owner);
    } catch {
      throw new ProviderUnavailableError("rpc");
    }
  }

  private async ratesOrNull(): Promise<UsdRates | null> {
    try {
      return await this.deps.market.usdRates();
    } catch (e) {
      if (e instanceof FxUnavailableError) return null;
      throw e;
    }
  }

  private row(h: Holding, mint: MintInspection, market: MarketSnapshot, v: Extract<Valuation, { ok: true }>, currency: Fiat): TokenRow {
    return {
      mint: h.mint,
      program: h.program,
      symbol: market.symbol,
      name: market.name,
      imageUrl: market.imageUrl,
      decimals: h.decimals,
      spendableBaseUnits: h.spendable.toString(),
      frozenBaseUnits: h.frozen.toString(),
      spendableText: formatTokenAmount(h.spendable, h.decimals),
      frozenText: h.frozen > 0n ? formatTokenAmount(h.frozen, h.decimals) : null,
      accountCount: h.accountCount,
      currency,
      fiatValue: formatDecimal(v.fiat, 6),
      fiatText: formatFiat(v.fiat, currency),
      priceUsd: formatDecimal(v.priceUsd, 12),
      marketFetchedAt: new Date(market.fetchedAt).toISOString(),
      unsupported: mint.rejections.map((code) => ({ code, message: REASON_TEXT[code] })),
    };
  }

  /** Aggregated spendable and frozen balance of one mint for the payer wallet (RPC only). */
  async balanceOf(owner: string, mint: string): Promise<{ spendable: bigint; frozen: bigint }> {
    const h = aggregateHoldings((await this.accounts(owner)).filter((a) => a.mint === mint))[0];
    return { spendable: h?.spendable ?? 0n, frozen: h?.frozen ?? 0n };
  }

  /** Tokens the wallet can spend (> 0) that CoinGecko values above zero in `currency`. */
  async portfolio(owner: string, currency: Fiat): Promise<PortfolioResult> {
    const holdings = aggregateHoldings(await this.accounts(owner)).filter((h) => h.spendable > 0n);
    if (holdings.length === 0) return { currency, tokens: [], truncated: false, partial: false };
    const truncated = holdings.length > MAX_PRICED_MINTS;
    const batch = holdings.slice(0, MAX_PRICED_MINTS);

    // Price first (batched, no RPC), then inspect only mints CoinGecko prices. Cutting happens after ranking.
    const rates = await this.ratesOrNull();
    if (!rates) throw new ProviderUnavailableError("coingecko");
    const snapshots = await this.deps.market.batchSnapshots(batch.map((h) => h.mint));
    const failures = batch.filter((h) => !snapshots.get(h.mint)).length;
    if (failures === batch.length) throw new ProviderUnavailableError("coingecko");
    let partial = failures > 0;

    const candidates = batch.filter((h) => {
      const m = snapshots.get(h.mint);
      return m && m.hasPool && m.priceUsd !== null && m.priceUsd > 0n;
    });
    const inspections = await this.deps.market.inspectMints(candidates.map((h) => h.mint));
    if (candidates.length > 0 && candidates.every((h) => !inspections.get(h.mint))) throw new ProviderUnavailableError("rpc");

    const valued: { row: TokenRow; fiat: Decimal }[] = [];
    for (const h of candidates) {
      const info = inspections.get(h.mint) ?? null;
      if (!info) {
        partial = true;
        continue;
      }
      // A mint that is not a mint on chain cannot hold a real balance.
      if (info.decimals === null) continue;
      const market = snapshots.get(h.mint)!;
      const v = valueHolding(h, info, market, rates, currency, this.now());
      if (v.ok) valued.push({ row: this.row(h, info, market, v, currency), fiat: v.fiat });
    }

    valued.sort((a, b) => (a.fiat === b.fiat ? (a.row.mint < b.row.mint ? -1 : 1) : a.fiat > b.fiat ? -1 : 1));
    const tokens = valued.map((v) => v.row);
    return { currency, tokens, truncated, partial };
  }

  /** Mint address search. Steps follow PAYMENT_FLOWS.md "Mint search". */
  async searchMint(owner: string, input: string, currency: Fiat): Promise<MintSearchResult> {
    const mint = input.trim();
    const base: MintSearchResult = {
      outcome: "invalid_address",
      mint,
      selectable: false,
      inPortfolio: false,
      program: null,
      reasons: [],
      token: null,
      identity: null,
      frozenText: null,
    };
    if (!isValidAddress(mint)) return { ...base, reasons: [{ code: "INVALID_ADDRESS", message: "This is not a valid Solana address." }] };

    // 1. Inspect the mint on chain (RPC).
    const info = (await this.deps.market.inspectMints([mint], true)).get(mint) ?? null;
    if (!info) throw new ProviderUnavailableError("rpc");
    const rej = (codes: MintRejection[]) => codes.map((code) => ({ code, message: REASON_TEXT[code] }));
    if (info.rejections.includes("MINT_NOT_FOUND")) return { ...base, outcome: "mint_not_found", reasons: rej(["MINT_NOT_FOUND"]) };
    if (info.rejections.includes("MINT_NOT_A_MINT")) return { ...base, outcome: "not_a_mint", program: info.program, reasons: rej(["MINT_NOT_A_MINT"]) };
    if (!info.ok || info.decimals === null) return { ...base, outcome: "unsupported", program: info.program, reasons: rej(info.rejections) };

    // 2. Identity and market from CoinGecko only.
    const market = await this.deps.market.snapshot(mint, FRESH_MAX_MS);
    if (!market) throw new ProviderUnavailableError("coingecko");
    const identity = { symbol: market.symbol, name: market.name, imageUrl: market.imageUrl, decimals: market.decimals };
    if (!market.hasPool || !market.coingeckoId || market.mappingAmbiguous) {
      const code = market.mappingAmbiguous ? "MAPPING_AMBIGUOUS" : "NO_POOL";
      return { ...base, outcome: "not_indexed", program: info.program, identity, reasons: [{ code, message: REASON_TEXT[code] }] };
    }

    // 3. The wallet's accounts for this mint.
    const holding = aggregateHoldings((await this.accounts(owner)).filter((a) => a.mint === mint))[0];
    const common = { ...base, program: info.program, identity };
    if (!holding || (holding.spendable === 0n && holding.frozen === 0n)) {
      return { ...common, outcome: "not_held", reasons: [{ code: "NOT_HELD", message: "Your wallet does not hold this token, so it cannot be used to pay." }] };
    }
    const frozenText = holding.frozen > 0n ? formatTokenAmount(holding.frozen, holding.decimals) : null;
    if (holding.spendable === 0n) {
      return { ...common, outcome: "frozen_only", frozenText, reasons: [{ code: "ACCOUNT_FROZEN", message: REASON_TEXT.ACCOUNT_FROZEN }] };
    }

    // 4. Valuation reliability.
    const rates = await this.ratesOrNull();
    const v = valueHolding(holding, info, market, rates, currency, this.now());
    if (!v.ok) {
      return { ...common, outcome: "valuation_unavailable", frozenText, reasons: [{ code: v.reason.toUpperCase(), message: "No reliable value is available for this token right now." }] };
    }
    return { ...common, outcome: "held", selectable: true, inPortfolio: true, frozenText, token: this.row(holding, info, market, v, currency) };
  }
}
