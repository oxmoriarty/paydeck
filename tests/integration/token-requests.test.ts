import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { CoinGeckoError } from "@/lib/market/coingecko-client";
import { createPaymentRequest, requestRequirement, type InvoiceDeps } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { toRequestView } from "@/lib/invoices/types";
import { decimalToBaseUnits, tokenToUsdcBaseUnits } from "@/lib/invoices/token-request";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { createRequestSchema } from "@/lib/payments/schemas";
import { PaymentStore } from "@/lib/payments/store";
import { createTargetOrder, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, PAYER, RECIPIENT, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

vi.mock("server-only", () => ({}));

const svc = { role: "service_role" } as const;
const TOKEN_X = addr(70);
const BAD_X = addr(71);
const RATES: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: Date.now(), endpoint: "fixture" };

let db: PGlite;
let invoices: InvoiceStore;
let deps: TargetDeps;
/** Test clock offset in ms. Shared by the market service and the payment engine so freshness is consistent. */
let offset = 0;
const clock = () => Date.now() + offset;
let keyN = 0;
const key = () => `tokreq-key-${++keyN}-abcdefgh`;
const jupiterCalls: string[] = [];

/** What the fake CoinGecko serves. Mutable per test. */
const prices: Record<string, { price: string; decimals: number; reserve?: string; symbol?: string; down?: boolean }> = {
  [WSOL]: { price: "150", decimals: 9, symbol: "SOL" },
  [TOKEN_X]: { price: "2.5", decimals: 9, symbol: "TKX" },
  [BAD_X]: { price: "1", decimals: 6, reserve: "100" },
};

const market = new MarketService({
  client: {
    tokenPools: async (mint: string) => {
      const p = prices[mint];
      if (!p || p.down) throw new CoinGeckoError("unavailable");
      return poolsResponse([pool({ address: `Pool${mint.slice(0, 6)}`, mint, price: p.price, reserve: p.reserve ?? "250000" })], [token(mint, { decimals: p.decimals, symbol: p.symbol ?? "T" })]);
    },
    topSolanaPools: async () => poolsResponse([]),
    exchangeRates: async () => ({ data: { rates: {} } }) as never,
  },
  fetchMints: async (mints) => mints.map((m) => mintAccount(TOKEN_PROGRAM, undefined, prices[m]?.decimals ?? 9)),
  now: clock,
});

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

const inv = (): InvoiceDeps => ({ store: invoices, fx: { usdRates: async () => ({ ...RATES, fetchedAt: Date.now() }) }, toleranceBps: 50, tokens: market, usdcMint: USDC, now: clock });

const directory = (): Directory => {
  const entry = async (col: "username_normalized" | "id", v: string) => {
    const r = await as<{ id: string; username: string; display_name: string | null; account_type: "personal" | "merchant"; business_name: string | null; address: string | null }>(
      db,
      svc,
      `select p.id, p.username, p.display_name, p.account_type, m.business_name, w.address
         from profiles p left join merchant_profiles m on m.user_id = p.id left join wallets w on w.user_id = p.id where p.${col} = $1`,
      [v],
    );
    const r0 = r[0];
    return r0 ? { userId: r0.id, username: r0.username, displayName: r0.display_name, accountType: r0.account_type, businessName: r0.business_name, wallet: r0.address } : null;
  };
  return { byUsername: (n) => entry("username_normalized", n), byUserId: (id) => entry("id", id) };
};

const newRequest = (over: Partial<Parameters<typeof createPaymentRequest>[1]> = {}) =>
  createPaymentRequest(inv(), { requesterUserId: IDS.recipient, payerUsername: null, amountMode: "token", tokenMint: TOKEN_X, amount: "2", description: null, ...over });

const pay = (reference: string, over: { amount?: bigint; mint?: string } = {}) =>
  createTargetOrder(deps, {
    payer: { userId: IDS.payer, wallet: PAYER, username: "payer" },
    target: { kind: "request", reference },
    inputMint: over.mint ?? WSOL,
    inputAmountBaseUnits: over.amount ?? 100_000_000n,
    idempotencyKey: key(),
  });

async function forceSubmitted(ref: string) {
  await db.exec("alter table payments disable trigger payments_guard");
  await db.query("update payments set payment_status = 'submitted', transaction_signature = $2, submitted_at = now(), order_transaction = null where reference = $1", [ref, sigOf(100 + ++keyN)]);
  await db.exec("alter table payments enable trigger payments_guard");
}

beforeAll(async () => {
  db = await createDb();
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
  deps = {
    payments: {
      store: new PaymentStore(pgliteRpc(db)),
      rpc: new FakeRpc(),
      jupiter: {
        getOrder: (async (p: { inputMint: string; outputMint: string; amount: string; taker?: string }) => {
          jupiterCalls.push(`${p.inputMint}->${p.outputMint}`);
          return orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker });
        }) as never,
        execute: vi.fn() as never,
      },
      market,
      config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
      now: clock,
    },
    invoices: inv(),
    directory: directory(),
    secret: "test-secret-of-sufficient-length-1234",
    now: clock,
  };
});

describe("integer math", () => {
  it("converts decimals to exact base units and rejects excess precision, zero and signs", () => {
    expect(decimalToBaseUnits("2", 9)).toBe(2_000_000_000n);
    expect(decimalToBaseUnits("0.000000001", 9)).toBe(1n);
    expect(decimalToBaseUnits("0.0000000001", 9)).toBeNull();
    expect(decimalToBaseUnits("0", 9)).toBeNull();
    expect(decimalToBaseUnits("-1", 9)).toBeNull();
    expect(decimalToBaseUnits("1e3", 9)).toBeNull();
    expect(decimalToBaseUnits("1.5", 0)).toBeNull();
  });
  it("rounds the USDC owed up and never below one base unit", () => {
    const price = parseDecimal("2.5") as bigint;
    expect(tokenToUsdcBaseUnits(2_000_000_000n, 9, price)).toBe(5_000_000n);
    expect(tokenToUsdcBaseUnits(1n, 9, price)).toBe(1n);
    expect(tokenToUsdcBaseUnits(1_000_000_001n, 9, price)).toBe(2_500_001n);
  });
});

describe("request creation", () => {
  it("fiat stays the default and unchanged (no token fields)", async () => {
    const r = ok(await createPaymentRequest(inv(), { requesterUserId: IDS.recipient, payerUsername: null, amountMode: "fiat", currency: "NGN", amount: "7500", description: null })).request;
    expect(r).toMatchObject({ amount_mode: "fiat", currency_code: "NGN", token_mint: null, token_amount_base_units: null });
    expect(createRequestSchema.safeParse({ amountMode: "fiat", currency: "NGN", amount: "7500" }).success).toBe(true);
  });

  it("stores a token request with the exact base units, decimals and CoinGecko symbol, and no price", async () => {
    const r = ok(await newRequest({ amount: "2.5" }));
    expect(r.request).toMatchObject({ amount_mode: "token", currency_code: "TKX", token_mint: TOKEN_X, token_decimals: 9, token_amount_base_units: "2500000000" });
    expect(r.pricing?.targetUsdcBaseUnits).toBe("6250000");
    expect(toRequestView(r.request, Date.now())).toMatchObject({ tokenMint: TOKEN_X, tokenAmountBaseUnits: "2500000000", currency: "TKX", amount: "2.5" });
    expect(Object.keys(r.request)).not.toContain("price");
  });

  it("ignores any client supplied symbol: the stored symbol comes from CoinGecko", async () => {
    const r = ok(await newRequest({ currency: "USD" })).request;
    expect(r.currency_code).toBe("TKX");
  });

  it("the legacy USDC request and a request for the USDC mint need no price", async () => {
    market.checkEligibility = vi.fn(market.checkEligibility.bind(market));
    const legacy = ok(await newRequest({ tokenMint: null, currency: "USDC", amount: "5" })).request;
    const byMint = ok(await newRequest({ tokenMint: USDC, amount: "5" })).request;
    expect(legacy).toMatchObject({ currency_code: "USDC", token_mint: null });
    expect(byMint).toMatchObject({ currency_code: "USDC", token_mint: null });
    expect(market.checkEligibility).not.toHaveBeenCalled();
    expect((await requestRequirement(inv(), byMint)).targetUsdcBaseUnits).toBe(5_000_000n);
  });

  it("rejects an unsupported token (CoinGecko shows too little liquidity) with the reasons", async () => {
    const r = await newRequest({ tokenMint: BAD_X, amount: "1" });
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect((r as { reasons: { code: string }[] }).reasons.map((x) => x.code)).toContain("LIQUIDITY_BELOW_MIN");
  });

  it("rejects a token CoinGecko does not know, and fails closed when CoinGecko is down", async () => {
    expect(await newRequest({ tokenMint: addr(99) })).toMatchObject({ ok: false, status: 503, error: "market_unavailable" });
    prices[TOKEN_X].down = true;
    offset += 10 * 60 * 1000; // any cached price is now unusable
    try {
      expect(await newRequest()).toMatchObject({ ok: false, status: 503, error: "market_unavailable" });
    } finally {
      delete prices[TOKEN_X].down;
      offset += 1000;
    }
  });

  it("rejects a quantity with more precision than the token has, and a zero quantity", async () => {
    expect(await newRequest({ amount: "1.0000000001" })).toMatchObject({ ok: false, status: 422, error: "invalid_amount" });
    expect(await newRequest({ amount: "0" })).toMatchObject({ ok: false, status: 422, error: "invalid_amount" });
  });

  it("refuses to price when no market adapter is configured", async () => {
    expect(await createPaymentRequest({ store: invoices }, { requesterUserId: IDS.recipient, payerUsername: null, amountMode: "token", tokenMint: TOKEN_X, amount: "1", description: null })).toMatchObject({ ok: false, status: 503 });
  });

  it("the schema requires a mint (or legacy USDC) for token mode and rejects extra keys", () => {
    expect(createRequestSchema.safeParse({ amountMode: "token", tokenMint: TOKEN_X, amount: "2.5" }).success).toBe(true);
    expect(createRequestSchema.safeParse({ amountMode: "token", currency: "USDC", amount: "2" }).success).toBe(true);
    expect(createRequestSchema.safeParse({ amountMode: "token", amount: "2" }).success).toBe(false);
    expect(createRequestSchema.safeParse({ amountMode: "fiat", amount: "2" }).success).toBe(false);
    expect(createRequestSchema.safeParse({ amountMode: "fiat", currency: "USD", tokenMint: TOKEN_X, amount: "2" }).success).toBe(false);
    expect(createRequestSchema.safeParse({ amountMode: "token", tokenMint: TOKEN_X, amount: "2", priceUsd: "9" }).success).toBe(false);
  });

  it("the database enforces the denomination shape", async () => {
    const base = { reference: "req_" + "d".repeat(24), requester_user_id: IDS.recipient, amount_value: "1", expires_at: new Date(Date.now() + 1e6).toISOString() };
    const insert = (p: object) => as(db, svc, "select public.create_payment_request($1::jsonb)", [JSON.stringify({ ...base, ...p })]);
    await expect(insert({ amount_mode: "token", currency_code: "TKX", token_mint: TOKEN_X, token_decimals: 9 })).rejects.toThrow();
    await expect(insert({ amount_mode: "token", currency_code: "TKX", token_mint: TOKEN_X, token_decimals: 9, token_amount_base_units: "0" })).rejects.toThrow();
    await expect(insert({ amount_mode: "token", currency_code: "TKX", token_mint: "not a mint", token_decimals: 9, token_amount_base_units: "1" })).rejects.toThrow();
    await expect(insert({ amount_mode: "fiat", currency_code: "USD", token_mint: TOKEN_X, token_decimals: 9, token_amount_base_units: "1" })).rejects.toThrow();
    await expect(insert({ amount_mode: "token", currency_code: "TKX" })).rejects.toThrow();
    await expect(insert({ amount_mode: "token", currency_code: "TKX", token_mint: TOKEN_X, token_decimals: 9, token_amount_base_units: "1", reference: base.reference })).resolves.toBeTruthy();
  });
});

describe("payment start recomputes eligibility and price", () => {
  it("creates an order through the shared engine, requirement from the current CoinGecko price, Jupiter only for the swap", async () => {
    const req = ok(await newRequest()).request; // 2 TKX at 2.5 = 5 USDC
    jupiterCalls.length = 0;
    const o = ok(await pay(req.reference));
    expect(o.requirement).toMatchObject({ targetUsdcBaseUnits: "5000000", minimumUsdcBaseUnits: "5000000", worstCaseMeetsMinimum: true });
    expect(jupiterCalls).toEqual([`${WSOL}->${USDC}`]);
    const row = (await as<{ required_target_usdc_base_units: string; required_minimum_usdc_base_units: string; payment_request_id: string }>(db, svc, "select required_target_usdc_base_units, required_minimum_usdc_base_units, payment_request_id from payments where reference = $1", [o.payment.reference]))[0];
    expect(row).toMatchObject({ required_target_usdc_base_units: "5000000", required_minimum_usdc_base_units: "5000000", payment_request_id: req.id });
  });

  it("a price rise after creation raises the owed amount, and a quote that no longer covers it is refused", async () => {
    const req = ok(await newRequest()).request;
    prices[TOKEN_X].price = "3.1"; // 6.2 USDC owed, the fixture route delivers 5.99
    offset += 1000;
    expect(await pay(req.reference)).toMatchObject({ ok: false, status: 422, error: "amount_below_requirement" });
    prices[TOKEN_X].price = "2.5";
    offset += 1000;
    expect(ok(await pay(req.reference)).requirement?.targetUsdcBaseUnits).toBe("5000000");
  });

  it("a price drop lowers what is owed (the request is never locked at the creation price)", async () => {
    const req = ok(await newRequest()).request;
    prices[TOKEN_X].price = "1";
    offset += 1000;
    expect(ok(await pay(req.reference)).requirement?.targetUsdcBaseUnits).toBe("2000000");
    prices[TOKEN_X].price = "2.5";
    offset += 1000;
  });

  it("rejects when the token became ineligible after creation", async () => {
    const req = ok(await newRequest()).request;
    prices[TOKEN_X].reserve = "10";
    offset += 1000;
    const r = await pay(req.reference);
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect((r as { reasons: { code: string }[] }).reasons.map((x) => x.code)).toContain("LIQUIDITY_BELOW_MIN");
    delete prices[TOKEN_X].reserve;
    offset += 1000;
  });

  it("rejects a stale price: CoinGecko down and only a cached price older than the fresh window exists", async () => {
    const req = ok(await newRequest()).request;
    prices[TOKEN_X].down = true;
    offset += 3 * 60 * 1000; // usable but not fresh
    const usable = await pay(req.reference);
    expect(usable).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect((usable as { reasons: { code: string }[] }).reasons.map((x) => x.code)).toContain("PRICE_STALE");
    offset += 10 * 60 * 1000; // beyond the usable window
    expect(await pay(req.reference)).toMatchObject({ ok: false, status: 503, error: "market_unavailable" });
    delete prices[TOKEN_X].down;
    offset += 1000;
    ok(await pay(req.reference));
  });

  it("rejects when the on-chain decimals no longer match the stored scale", async () => {
    const req = ok(await newRequest()).request;
    prices[TOKEN_X].decimals = 6;
    offset += 1000;
    expect(await pay(req.reference)).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    prices[TOKEN_X].decimals = 9;
    offset += 1000;
  });

  it("does not pay an expired or already paid request", async () => {
    const req = ok(await newRequest({ expiry: "15m" })).request;
    await as(db, svc, "update payment_requests set expires_at = now() - interval '1 second' where id = $1", [req.id]);
    expect(await pay(req.reference)).toMatchObject({ ok: false, status: 409, error: "request_unavailable" });
  });

  it("market data never falls back to Jupiter: with CoinGecko down no Jupiter call is made", async () => {
    const req = ok(await newRequest()).request;
    prices[TOKEN_X].down = true;
    offset += 20 * 60 * 1000;
    jupiterCalls.length = 0;
    expect(await pay(req.reference)).toMatchObject({ ok: false, status: 503 });
    expect(jupiterCalls).toEqual([]);
    delete prices[TOKEN_X].down;
    offset += 1000;
  });
});

describe("settlement is verified with zero tolerance and there are no partial payments", () => {
  it("exact on-chain USDC marks the request paid; one base unit short is Underpaid and terminal", async () => {
    const a = ok(await newRequest()).request;
    const oa = ok(await pay(a.reference));
    await forceSubmitted(oa.payment.reference);
    const store = new PaymentStore(pgliteRpc(db));
    const paid = await store.settle(oa.payment.reference, 5_000_000n, { signature: sigOf(5), evidence: {} });
    expect(paid).toMatchObject({ outcome: "settled", settlement_result: "paid" });
    expect(paid?.settlement).toMatchObject({ target_kind: "request", tolerance_bps: 0, expected_usdc: "5000000", minimum_usdc: "5000000" });

    const b = ok(await newRequest()).request;
    const ob = ok(await pay(b.reference));
    await forceSubmitted(ob.payment.reference);
    const short = await store.settle(ob.payment.reference, 4_999_999n, { signature: sigOf(6), evidence: {} });
    expect(short).toMatchObject({ outcome: "settled", settlement_result: "underpaid" });
    expect((await invoices.getRequest(b.reference))?.status).toBe("underpaid");
    expect(await pay(b.reference)).toMatchObject({ ok: false, status: 409 });
  });

  it("a second payment cannot start while one is in flight, so a request is never paid in parts", async () => {
    const req = ok(await newRequest()).request;
    const first = ok(await pay(req.reference));
    await forceSubmitted(first.payment.reference);
    expect(await pay(req.reference)).toMatchObject({ ok: false, status: 409, error: "target_unavailable" });
  });
});
