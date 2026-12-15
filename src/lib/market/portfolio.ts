import bs58 from "bs58";
import { CURRENCY_EXPONENT } from "../invoices/currency";
import { SOL_SAFETY_MARGIN_LAMPORTS } from "../payments/direct-usdc";
import { isNativeSolMint } from "../payments/recipient-gets";
import { WRAPPED_SOL_MINT } from "../solana/ata";
import type { MintInspection, MintRejection } from "../solana/mint-policy";
import type { WalletTokenAccount } from "../solana/rpc-token-accounts";
import { CoinGeckoError } from "./coingecko-client";
import { FRESH_MAX_MS } from "./config";
import { formatDecimal, fromBaseUnits, mul, type Decimal } from "./decimal";
import { REASON_TEXT } from "./eligibility";
import { classifyAge } from "./freshness";
import { FxUnavailableError, tokenPriceIn, type Fiat, type UsdRates } from "./fx";
import type { MarketService } from "./service";
import { candidatesFromPools, marketIneligibility, normalizeSearchQuery, rankResults, SEARCH_RESULT_CAP, type SearchCandidate } from "./token-search";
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
  /** True for the wallet's native SOL balance (lamports). Native SOL has no token account. */
  native?: boolean;
  /** Native only: the full lamport balance. `spendable` is this minus the fee reserve. */
  total?: bigint;
}

export const SOL_DECIMALS = 9;
/** Labels of the native SOL row. Price and logo still come from CoinGecko (the wrapped SOL mint record). */
export const NATIVE_SOL_SYMBOL = "SOL";
export const NATIVE_SOL_NAME = "Solana";
export const WRAPPED_SOL_LABEL = "Wrapped SOL";
export const WRAPPED_SOL_REASON_CODE = "WRAPPED_SOL_NOT_SPENDABLE";
export const WRAPPED_SOL_REASON = "Wrapped SOL in a token account cannot be used to pay. Your SOL balance can.";

/**
 * Native SOL as a holding. The quantity shown is the full balance, the spendable amount keeps the existing
 * SOL safety margin so a payment can never leave no SOL for the network fee. It is never frozen.
 */
export function nativeHolding(lamports: bigint): Holding {
  return {
    mint: WRAPPED_SOL_MINT,
    program: "token",
    decimals: SOL_DECIMALS,
    spendable: lamports > SOL_SAFETY_MARGIN_LAMPORTS ? lamports - SOL_SAFETY_MARGIN_LAMPORTS : 0n,
    frozen: 0n,
    accountCount: 0,
    native: true,
    total: lamports,
  };
}

/** Whether a text query names the native SOL asset (same case insensitive contains rule as CoinGecko candidates). */
export function matchesNativeSol(lowerQuery: string): boolean {
  return NATIVE_SOL_SYMBOL.toLowerCase().includes(lowerQuery) || NATIVE_SOL_NAME.toLowerCase().includes(lowerQuery);
}

/** The CoinGecko name of the wrapped SOL token account row, never the same text as the native row. */
function wrappedIdentity(symbol: string | null, name: string | null): { symbol: string | null; name: string } {
  const n = (name ?? "").trim();
  const clash = n === "" || n.toLowerCase() === NATIVE_SOL_NAME.toLowerCase() || n.toLowerCase() === NATIVE_SOL_SYMBOL.toLowerCase();
  return { symbol, name: clash ? WRAPPED_SOL_LABEL : n };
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
  let fiat: Decimal;
  try {
    // D-51: CoinGecko's direct price in the currency when it has one, else the USD price converted with /exchange_rates.
    fiat = mul(fromBaseUnits(holding.spendable, mintInfo.decimals), tokenPriceIn(market, currency, rates, now).price);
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
  /** True for the wallet's native SOL. A token account holding wrapped SOL has the same mint with native false. */
  native: boolean;
  currency: Fiat;
  /** Decimal string in the preferred currency, 6 places. */
  fiatValue: string;
  fiatText: string;
  priceUsd: string;
  /** One token's price in the preferred currency, as text ("$1.55"). */
  priceText?: string;
  /** CoinGecko 24 hour price change in percent, 2 places. Absent when CoinGecko sent none. Never estimated. */
  change24hPct?: number;
  marketFetchedAt: string;
  /** Present when the token can never be paid with (unsupported program or extension). Visibility is not payment eligibility. */
  unsupported: { code: MintRejection; message: string }[];
}

export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: "rpc" | "coingecko",
    /** Where in the load it failed ("rates", "prices", "wallet"). Logged as a code, never shown. */
    readonly stage?: string,
    /** The CoinGecko failure that caused this, for logs only. */
    readonly cause?: CoinGeckoError,
  ) {
    super(`${provider}_unavailable`);
  }
}

export interface PortfolioDeps {
  market: Pick<MarketService, "snapshot" | "batchSnapshots" | "inspectMints" | "usdRates"> & Partial<Pick<MarketService, "searchPools" | "attachFiatPrices">>;
  fetchTokenAccounts: (owner: string) => Promise<WalletTokenAccount[]>;
  /** Native SOL balance in lamports (RPC getBalance). When absent native SOL is not listed. */
  fetchLamports?: (owner: string) => Promise<bigint>;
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

/** One name, symbol or address search result. Always carries the full mint. Chosen only when the client's row state says so. */
export interface SearchRow {
  mint: string;
  program: "token" | "token-2022";
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  /** CoinGecko coin id, used only to link to the coin page. Null when unknown. */
  coingeckoId: string | null;
  decimals: number;
  /** True for the wallet's native SOL. A token account holding wrapped SOL has the same mint with native false. */
  native: boolean;
  /** True when the wallet has a spendable balance. */
  held: boolean;
  spendableBaseUnits: string;
  spendableText: string;
  frozenText: string | null;
  currency: Fiat;
  /** Value of the spendable balance in the preferred currency ("\u20a60.00" when none is held). */
  fiatText: string;
  priceUsd: string;
  /** Price of one token in the preferred currency. */
  priceText: string;
  /** Known without a payment: Token-2022 extension, frozen, liquidity, volume. Null means none. */
  serverReason: string | null;
  serverReasonCode: string | null;
}

export interface TokenSearchResult {
  currency: Fiat;
  kind: "address" | "text";
  results: SearchRow[];
  /** Why there are no results (invalid input, unknown mint, no market data). Null when results exist or the search simply found nothing. */
  notice: string | null;
}

/** Native SOL is labelled SOL, a token account holding wrapped SOL keeps CoinGecko's name (never the native label). */
function tokenIdentity(h: Pick<Holding, "mint" | "native">, symbol: string | null, name: string | null): { symbol: string | null; name: string | null } {
  if (h.native) return { symbol: NATIVE_SOL_SYMBOL, name: NATIVE_SOL_NAME };
  if (h.mint === WRAPPED_SOL_MINT) return wrappedIdentity(symbol, name);
  return { symbol, name };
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
      throw new ProviderUnavailableError("rpc", "token_accounts");
    }
  }

  /** Native SOL balance, or null when native SOL is not configured. */
  private async lamports(owner: string): Promise<bigint | null> {
    if (!this.deps.fetchLamports) return null;
    try {
      return await this.deps.fetchLamports(owner);
    } catch {
      throw new ProviderUnavailableError("rpc", "lamports");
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

  private hasDirectPrice(market: MarketSnapshot, currency: Fiat): boolean {
    try {
      return tokenPriceIn(market, currency, null, this.now()).source === "direct";
    } catch {
      return false;
    }
  }

  /** One token's price in the account's currency, or null when it cannot be computed. The price text must never hide a token. */
  private priceFiat(market: MarketSnapshot, currency: Fiat, rates: UsdRates | null): Decimal | null {
    try {
      return tokenPriceIn(market, currency, rates, this.now()).price;
    } catch {
      return null;
    }
  }

  private row(h: Holding, mint: MintInspection, market: MarketSnapshot, v: Extract<Valuation, { ok: true }>, currency: Fiat, priceFiat: Decimal | null): TokenRow {
    const ident = tokenIdentity(h, market.symbol, market.name);
    const wrapped = h.mint === WRAPPED_SOL_MINT && !h.native;
    return {
      mint: h.mint,
      program: h.program,
      symbol: ident.symbol,
      name: ident.name,
      imageUrl: market.imageUrl,
      decimals: h.decimals,
      spendableBaseUnits: h.spendable.toString(),
      frozenBaseUnits: h.frozen.toString(),
      // Native SOL shows the full balance. Only the spendable amount excludes the fee reserve.
      spendableText: formatTokenAmount(h.native ? (h.total ?? h.spendable) : h.spendable, h.decimals),
      frozenText: h.frozen > 0n ? formatTokenAmount(h.frozen, h.decimals) : null,
      accountCount: h.accountCount,
      native: h.native === true,
      currency,
      fiatValue: formatDecimal(v.fiat, 6),
      fiatText: formatFiat(v.fiat, currency),
      priceUsd: formatDecimal(v.priceUsd, 12),
      ...(priceFiat ? { priceText: formatFiat(priceFiat, currency) } : {}),
      ...(market.change24hPct != null ? { change24hPct: market.change24hPct } : {}),
      marketFetchedAt: new Date(market.fetchedAt).toISOString(),
      unsupported: wrapped
        ? [{ code: WRAPPED_SOL_REASON_CODE as MintRejection, message: WRAPPED_SOL_REASON }]
        : mint.rejections.map((code) => ({ code, message: REASON_TEXT[code] })),
    };
  }

  /** Aggregated spendable and frozen balance of one mint for the payer wallet (RPC only). */
  async balanceOf(owner: string, mint: string): Promise<{ spendable: bigint; frozen: bigint }> {
    // The wrapped SOL mint is paid from native SOL, never from wrapped SOL token accounts.
    if (isNativeSolMint(mint)) {
      const lamports = await this.lamports(owner);
      if (lamports !== null) return { spendable: nativeHolding(lamports).spendable, frozen: 0n };
    }
    const h = aggregateHoldings((await this.accounts(owner)).filter((a) => a.mint === mint))[0];
    return { spendable: h?.spendable ?? 0n, frozen: h?.frozen ?? 0n };
  }

  /** Tokens the wallet can spend (> 0) that CoinGecko values above zero in `currency`. */
  async portfolio(owner: string, currency: Fiat): Promise<PortfolioResult> {
    const [accounts, lamports] = await Promise.all([this.accounts(owner), this.lamports(owner)]);
    const holdings = aggregateHoldings(accounts).filter((h) => h.spendable > 0n);
    // Native SOL is listed while any lamports remain, even when all of it is the fee reserve (the row then cannot cover a payment).
    if (lamports !== null && lamports > 0n) holdings.unshift(nativeHolding(lamports));
    if (holdings.length === 0) return { currency, tokens: [], truncated: false, partial: false };
    const truncated = holdings.length > MAX_PRICED_MINTS;
    const batch = holdings.slice(0, MAX_PRICED_MINTS);

    // Price first (batched, no RPC), then inspect only mints CoinGecko prices. Cutting happens after ranking.
    const rates = await this.ratesOrNull();
    const snapshots = await this.deps.market.batchSnapshots([...new Set(batch.map((h) => h.mint))]);
    const failures = batch.filter((h) => !snapshots.get(h.mint)).length;
    if (failures === batch.length) throw new ProviderUnavailableError("coingecko", "prices", (snapshots as { failure?: CoinGeckoError }).failure);
    let partial = failures > 0;

    const candidates = batch.filter((h) => {
      const m = snapshots.get(h.mint);
      return m && m.hasPool && m.priceUsd !== null && m.priceUsd > 0n;
    });
    // Without /exchange_rates only tokens with a direct CoinGecko price in this currency can be valued (D-51). None: fail as before.
    if (!rates && !candidates.some((h) => this.hasDirectPrice(snapshots.get(h.mint)!, currency))) throw new ProviderUnavailableError("coingecko", "rates");
    const inspections = await this.deps.market.inspectMints([...new Set(candidates.map((h) => h.mint))]);
    if (candidates.length > 0 && candidates.every((h) => !inspections.get(h.mint))) throw new ProviderUnavailableError("rpc", "mints");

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
      // Native SOL is valued on its full balance, not only the spendable part.
      const v = valueHolding(h.native ? { spendable: h.total ?? h.spendable, decimals: h.decimals } : h, info, market, rates, currency, this.now());
      if (v.ok) valued.push({ row: this.row(h, info, market, v, currency, this.priceFiat(market, currency, rates)), fiat: v.fiat });
    }

    valued.sort((a, b) =>
      a.fiat === b.fiat ? (a.row.mint === b.row.mint ? (a.row.native ? -1 : 1) : a.row.mint < b.row.mint ? -1 : 1) : a.fiat > b.fiat ? -1 : 1,
    );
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
    let market = await this.deps.market.snapshot(mint, FRESH_MAX_MS);
    if (!market) throw new ProviderUnavailableError("coingecko");
    const identity = { symbol: market.symbol, name: market.name, imageUrl: market.imageUrl, decimals: market.decimals };
    if (!market.hasPool || !market.coingeckoId || market.mappingAmbiguous) {
      const code = market.mappingAmbiguous ? "MAPPING_AMBIGUOUS" : "NO_POOL";
      return { ...base, outcome: "not_indexed", program: info.program, identity, reasons: [{ code, message: REASON_TEXT[code] }] };
    }

    // 3. The wallet's accounts for this mint.
    // The wrapped SOL mint is the wallet's native SOL here, the same row the portfolio lists.
    const lamports = isNativeSolMint(mint) ? await this.lamports(owner) : null;
    const holding = lamports !== null ? (lamports > 0n ? nativeHolding(lamports) : undefined) : aggregateHoldings((await this.accounts(owner)).filter((a) => a.mint === mint))[0];
    const common = { ...base, program: info.program, identity };
    if (!holding || (holding.spendable === 0n && holding.frozen === 0n)) {
      return { ...common, outcome: "not_held", reasons: [{ code: "NOT_HELD", message: "Your wallet does not hold this token, so it cannot be used to pay." }] };
    }
    const frozenText = holding.frozen > 0n ? formatTokenAmount(holding.frozen, holding.decimals) : null;
    if (holding.spendable === 0n) {
      return { ...common, outcome: "frozen_only", frozenText, reasons: [{ code: "ACCOUNT_FROZEN", message: REASON_TEXT.ACCOUNT_FROZEN }] };
    }

    // 4. Valuation reliability. Direct NGN/EUR price from CoinGecko when it has one (D-51).
    const priced = new Map<string, MarketSnapshot | null>([[mint, market]]);
    await this.deps.market.attachFiatPrices?.(priced);
    market = priced.get(mint) ?? market;
    const rates = await this.ratesOrNull();
    const v = valueHolding(holding.native ? { spendable: holding.total ?? holding.spendable, decimals: holding.decimals } : holding, info, market, rates, currency, this.now());
    if (!v.ok) {
      return { ...common, outcome: "valuation_unavailable", frozenText, reasons: [{ code: v.reason.toUpperCase(), message: "No reliable value is available for this token right now." }] };
    }
    return { ...common, outcome: "held", selectable: true, inPortfolio: true, frozenText, token: this.row(holding, info, market, v, currency, this.priceFiat(market, currency, rates)) };
  }

  /**
   * Name, symbol or address search. CoinGecko finds and prices tokens, RPC supplies the wallet balance
   * and mint state. Jupiter is never used. Rows for tokens the wallet does not hold are returned too
   * (balance zero) so the client can show them inactive. Nothing here is a payment eligibility decision.
   */
  async searchTokens(owner: string, input: string, currency: Fiat): Promise<TokenSearchResult> {
    const trimmed = input.trim();
    const kind: "address" | "text" = isValidAddress(trimmed) ? "address" : "text";
    const empty = (notice: string | null): TokenSearchResult => ({ currency, kind, results: [], notice });
    let candidates: SearchCandidate[];
    if (kind === "address") {
      candidates = [{ mint: trimmed, symbol: null, name: null, imageUrl: null, coingeckoId: null, liquidityUsd: null, volume24hUsd: null }];
    } else {
      const q = normalizeSearchQuery(trimmed);
      if (!q.ok) return empty("Enter 2 to 64 letters or numbers, or a full token address.");
      if (!this.deps.market.searchPools) throw new Error("search_not_configured");
      try {
        candidates = candidatesFromPools(await this.deps.market.searchPools(q.query), q.query);
      } catch (e) {
        if (e instanceof CoinGeckoError) throw new ProviderUnavailableError("coingecko");
        throw e;
      }
      // CoinGecko names the wrapped SOL mint "Wrapped SOL", so "Solana" never finds it. The wallet's native SOL
      // is added by mint when the query names it. Price and logo still come from CoinGecko for that mint.
      if (this.deps.fetchLamports && matchesNativeSol(q.query.toLowerCase()) && !candidates.some((c) => c.mint === WRAPPED_SOL_MINT)) {
        candidates.unshift({ mint: WRAPPED_SOL_MINT, symbol: null, name: null, imageUrl: null, coingeckoId: null, liquidityUsd: null, volume24hUsd: null });
      }
      if (candidates.length === 0) return empty(null);
    }

    const rates = await this.ratesOrNull();
    const mints = candidates.map((c) => c.mint);
    const holdings = new Map(aggregateHoldings(await this.accounts(owner)).map((h) => [h.mint, h]));
    const lamports = mints.includes(WRAPPED_SOL_MINT) ? await this.lamports(owner) : null;
    const inspections = await this.deps.market.inspectMints(mints, kind === "address");
    if (mints.every((m) => !inspections.get(m))) throw new ProviderUnavailableError("rpc");

    // Address search reads the full pool data (liquidity and volume). Text search prices in one batch.
    const snaps = new Map<string, MarketSnapshot | null>();
    if (kind === "address") snaps.set(trimmed, await this.deps.market.snapshot(trimmed, FRESH_MAX_MS));
    else for (const [m, v] of await this.deps.market.batchSnapshots(mints)) snaps.set(m, v);
    if (mints.every((m) => !snaps.get(m))) throw new ProviderUnavailableError("coingecko");
    if (kind === "address") await this.deps.market.attachFiatPrices?.(snaps);
    // Without /exchange_rates only tokens with a direct CoinGecko price in this currency can be shown (D-51). None: fail as before.
    if (!rates && ![...snaps.values()].some((s) => s && this.hasDirectPrice(s, currency))) throw new ProviderUnavailableError("coingecko");

    let notice: string | null = null;
    const rows: SearchRow[] = [];
    for (const c of candidates) {
      const info = inspections.get(c.mint);
      const snap = snaps.get(c.mint);
      if (!info || !snap) continue;
      if (info.rejections.includes("MINT_NOT_FOUND")) {
        notice = "No token exists at this address.";
        continue;
      }
      if (info.rejections.includes("MINT_NOT_A_MINT")) {
        notice = "This address is not a token.";
        continue;
      }
      if (info.decimals === null || !snap.hasPool || !snap.coingeckoId || snap.mappingAmbiguous || snap.malformed || snap.priceUsd === null || snap.priceUsd === 0n) {
        notice = "CoinGecko has no market data for this token, so it cannot be used.";
        continue;
      }
      if (snap.decimals !== null && snap.decimals !== info.decimals) continue;
      const decimals = info.decimals;
      const now = this.now();
      let price: { price: Decimal };
      try {
        price = tokenPriceIn(snap, currency, rates, now);
      } catch (e) {
        if (e instanceof FxUnavailableError) continue;
        throw e;
      }
      const priceFiat = price.price;
      const emit = (h: Holding | undefined, serverReasonCode: string | null, serverReason: string | null) => {
        const spendable = h && h.decimals === decimals ? h.spendable : 0n;
        const frozen = h && h.decimals === decimals ? h.frozen : 0n;
        // Native SOL shows and is valued on its full balance, the spendable amount only drives the payment check.
        const shown = h?.native ? (h.total ?? spendable) : spendable;
        const ident = tokenIdentity({ mint: c.mint, native: h?.native }, snap.symbol ?? c.symbol, snap.name ?? c.name);
        rows.push({
          mint: c.mint,
          program: info.program === "token-2022" ? "token-2022" : "token",
          symbol: ident.symbol,
          name: ident.name,
          imageUrl: snap.imageUrl ?? c.imageUrl,
          coingeckoId: snap.coingeckoId ?? c.coingeckoId,
          decimals,
          native: h?.native === true,
          held: spendable > 0n,
          spendableBaseUnits: spendable.toString(),
          spendableText: formatTokenAmount(shown, decimals),
          frozenText: frozen > 0n ? formatTokenAmount(frozen, decimals) : null,
          currency,
          fiatText: formatFiat(mul(fromBaseUnits(shown, decimals), priceFiat), currency),
          priceUsd: formatDecimal(snap.priceUsd!, 12),
          priceText: formatFiat(priceFiat, currency),
          serverReason,
          serverReasonCode,
        });
      };

      if (c.mint === WRAPPED_SOL_MINT && lamports !== null) {
        // Native SOL: not subject to the liquidity and volume rules (those belong to swaps). Never frozen.
        emit(nativeHolding(lamports), null, null);
        // Wrapped SOL in token accounts is a separate row, shown only when the wallet holds some. It cannot pay.
        const wrapped = holdings.get(c.mint);
        if (wrapped && wrapped.spendable + wrapped.frozen > 0n) emit(wrapped, WRAPPED_SOL_REASON_CODE, WRAPPED_SOL_REASON);
        continue;
      }

      const holding = holdings.get(c.mint);
      const spendable = holding && holding.decimals === decimals ? holding.spendable : 0n;
      const frozen = holding && holding.decimals === decimals ? holding.frozen : 0n;
      let serverReasonCode: string | null = null;
      if (!info.ok) serverReasonCode = info.rejections[0];
      else if (frozen > 0n && spendable === 0n) serverReasonCode = "ACCOUNT_FROZEN";
      let serverReason = serverReasonCode ? REASON_TEXT[serverReasonCode as keyof typeof REASON_TEXT] : null;
      if (!serverReason) {
        const m = marketIneligibility(snap.liquidityUsd ?? c.liquidityUsd, kind === "address" ? snap.volume24hUsd : c.volume24hUsd);
        if (m) {
          serverReasonCode = m.code;
          serverReason = m.message;
        }
      }
      emit(holding, serverReasonCode, serverReason);
    }
    // Exact symbol or name matches lead among the wallet's own tokens (so "SOL" puts the native SOL balance first).
    const lowerQ = trimmed.toLowerCase();
    const exact = (r: SearchRow) => (kind === "text" && ((r.symbol ?? "").toLowerCase() === lowerQ || (r.name ?? "").toLowerCase() === lowerQ) ? 0 : 1);
    rows.sort((a, b) => exact(a) - exact(b));
    const results = rankResults(rows, SEARCH_RESULT_CAP);
    return { currency, kind, results, notice: results.length > 0 ? null : notice };
  }
}
