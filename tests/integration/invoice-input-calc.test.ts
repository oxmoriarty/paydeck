import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { createInvoice } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { JupiterError } from "@/lib/jupiter/client";
import { executePayment, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { createTargetOrder, resolveRecipient, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { invoiceReviewRows } from "@/lib/payments/invoice-review";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Automatic invoice input calculation against PGlite with the real migrations. Jupiter, RPC and CoinGecko are labelled doubles. */
const SECRET = "test-secret-of-sufficient-length-1234";
const PAYER_WALLET = addr(41);
const svc = { role: "service_role" } as const;
const RATES: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: Date.now(), endpoint: "fixture" };

let db: PGlite;
let payments: PaymentStore;
let invoices: InvoiceStore;
let rpc: FakeRpc;
let order: ReturnType<typeof vi.fn>;
let execute: ReturnType<typeof vi.fn>;
let deps: TargetDeps;
let keyN = 0;
const key = () => `calc-key-${++keyN}-abcdefgh`;
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

/** Market price 50 USD per SOL: 5 USDC is 0.1 SOL (100_000_000 lamports). */
const market = () =>
  new MarketService({
    client: {
      tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL, price: "50" })], [token(WSOL)]),
      exchangeRates: async () => ({ data: { rates: {} } }) as never,
    },
    fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
  });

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

type OrderParams = { inputMint: string; amount: string; taker?: string; receiver?: string };
/** A route that delivers `rate` USDC base units per 1000 input lamports (so 50 means price 50, no impact). */
function linearRoute(ratePer1000Lamports: bigint, cap: bigint | null = null, thresholdPct = 100n) {
  return async (p: OrderParams) => {
    const linear = (BigInt(p.amount) * ratePer1000Lamports) / 1000n;
    const out = cap !== null && linear > cap ? cap : linear;
    const o = await orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, recipient: p.receiver });
    return { ...o, outAmount: out.toString(), otherAmountThreshold: ((out * thresholdPct) / 100n).toString(), slippageBps: Number(100n - thresholdPct) * 100 };
  };
}

function fresh(over: { balance?: bigint | null; route?: (p: OrderParams) => Promise<unknown>; payNow?: () => number } = {}) {
  rpc = new FakeRpc();
  rpc.getMinimumBalanceForRentExemption = vi.fn(async () => 2_039_280n);
  order = vi.fn(over.route ?? linearRoute(50n));
  execute = vi.fn();
  const pay: PaymentDeps = {
    store: payments,
    rpc,
    jupiter: { getOrder: order as never, execute: execute as never },
    market: market(),
    balanceOf: over.balance === null ? undefined : async () => ({ spendable: over.balance ?? 10n ** 12n, frozen: 0n }),
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
    now: over.payNow,
  };
  deps = {
    payments: pay,
    invoices: { store: invoices, fx: { usdRates: async () => ({ ...RATES, fetchedAt: Date.now() }) }, toleranceBps: 50 },
    directory: directory(),
    secret: SECRET,
  };
}

beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
});

const invoice = async (amount = "5.00") =>
  ok(await createInvoice(deps.invoices, { merchantUserId: IDS.recipient, accountType: "merchant", description: "Order", amount, currency: "USD" })).invoice;

const payInvoice = (reference: string, over: Partial<Parameters<typeof createTargetOrder>[1]> = {}) =>
  createTargetOrder(deps, { payer: { userId: IDS.payer, wallet: PAYER_WALLET }, target: { kind: "invoice", reference }, inputMint: WSOL, idempotencyKey: key(), ...over });

const paymentCount = async () => Number((await db.query<{ n: string }>("select count(*)::text as n from payments")).rows[0].n);

describe("invoice input calculation (authenticated)", () => {
  it("calculates the input from the invoice minimum, ignoring a tampered client amount", async () => {
    fresh();
    const inv = await invoice("5.00"); // target 5_000_000, minimum 4_975_000 (50 bps, rounded up)
    expect(inv.minimum_settlement_usdc_base_units).toBe("4975000");
    const r = ok(await payInvoice(inv.reference, { inputAmountBaseUnits: 1n }));
    expect(order).toHaveBeenCalledTimes(1);
    expect(order.mock.calls[0][0]).toMatchObject({ inputMint: WSOL, amount: "99500000", taker: PAYER_WALLET, receiver: RECIPIENT });
    expect(r.payment.inputAmountBaseUnits).toBe("99500000");
    expect(r.quote?.invoice).toMatchObject({ targetUsdcBaseUnits: "5000000", minimumUsdcBaseUnits: "4975000", quotesUsed: 1, estimateInputBaseUnits: "99500000" });
    // A huge tampered amount changes nothing either.
    fresh();
    const inv2 = await invoice("5.00");
    const r2 = ok(await payInvoice(inv2.reference, { inputAmountBaseUnits: 10n ** 30n }));
    expect(r2.payment.inputAmountBaseUnits).toBe("99500000");
  });

  it("requotes from the measured shortfall and stops at the first sufficient order", async () => {
    // CoinGecko says 50 but the route delivers 49.
    fresh({ route: linearRoute(49n) });
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    expect(order).toHaveBeenCalledTimes(2);
    const first = BigInt(order.mock.calls[0][0].amount);
    const second = BigInt(order.mock.calls[1][0].amount);
    expect(second).toBeGreaterThan(first);
    expect(r.payment.inputAmountBaseUnits).toBe(second.toString());
    expect(BigInt(r.quote!.invoice!.netExpectedUsdcBaseUnits)).toBeGreaterThanOrEqual(4_975_000n);
    expect(r.quote!.invoice!.quotesUsed).toBe(2);
  });

  it("gives up after the quote cap, creates no payment and never returns a transaction", async () => {
    // The route saturates at 4 USDC however much is sent, so no input can ever meet the minimum.
    fresh({ route: linearRoute(50n, 4_000_000n) });
    const inv = await invoice("5.00");
    const before = await paymentCount();
    const r = await payInvoice(inv.reference);
    expect(r).toMatchObject({ ok: false, status: 422, error: "quote_below_minimum" });
    expect(order.mock.calls.length).toBeLessThanOrEqual(4);
    expect(order.mock.calls.length).toBe(4);
    expect(await paymentCount()).toBe(before);
    expect(JSON.stringify(r)).not.toContain("transaction");
  });

  it("stops without calling Jupiter when the required input exceeds the spendable balance", async () => {
    fresh({ balance: 50_000_000n });
    const inv = await invoice("5.00");
    const r = await payInvoice(inv.reference);
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible", detail: { requiredInputBaseUnits: "99500000", spendableBaseUnits: "50000000" } });
    expect((r as { reasons: { code: string }[] }).reasons[0].code).toBe("INSUFFICIENT_BALANCE");
    expect(order).not.toHaveBeenCalled();
  });

  it("stops when the scaled input would exceed the balance after a requote", async () => {
    fresh({ balance: 100_000_000n, route: linearRoute(40n) });
    const inv = await invoice("5.00");
    const r = await payInvoice(inv.reference);
    expect(r).toMatchObject({ ok: false, error: "token_ineligible" });
    expect(order).toHaveBeenCalledTimes(1);
  });

  it("refuses to calculate from stale CoinGecko data", async () => {
    fresh({ payNow: () => Date.now() + 10 * 60_000 });
    const inv = await invoice("5.00");
    const r = await payInvoice(inv.reference);
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect(order).not.toHaveBeenCalled();
  });

  it("maps no route, a failed order request and a 429 to safe failures without extra quotes", async () => {
    fresh({ route: async (p) => ({ ...(await orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker })), transaction: null }) });
    expect(await payInvoice((await invoice()).reference)).toMatchObject({ ok: false, status: 422, error: "order_no_transaction" });
    expect(order).toHaveBeenCalledTimes(1);

    fresh({ route: async () => Promise.reject(new JupiterError("network")) });
    expect(await payInvoice((await invoice()).reference)).toMatchObject({ ok: false, status: 503, error: "route_unavailable" });
    expect(order).toHaveBeenCalledTimes(1);

    fresh({ route: async () => Promise.reject(new JupiterError("rate_limited", 429)) });
    expect(await payInvoice((await invoice()).reference)).toMatchObject({ ok: false, status: 503, error: "busy" });
    expect(order).toHaveBeenCalledTimes(1);
  });

  it("reads the ATA rent from RPC and keeps every fee component separate in the review", async () => {
    fresh();
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    expect(rpc.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(165);
    expect(r.quote!.ata.rentLamports).toBe("2039280");
    const rows = invoiceReviewRows(r.quote!, { inputSymbol: "SOL", usdcMint: USDC })!;
    const keys = rows.map((x) => x.key);
    for (const k of ["invoice_amount", "minimum_usdc", "input_token", "available_balance", "calculated_input", "expected_output", "price_impact", "swap_fee", "platform_fee", "fee_mint", "slippage", "network_fee", "ata_rent", "total_cost"]) {
      expect(keys).toContain(k);
    }
    const byKey = Object.fromEntries(rows.map((x) => [x.key, x.value]));
    expect(byKey.invoice_amount).toBe("5 USDC");
    expect(byKey.minimum_usdc).toBe("4.975 USDC");
    expect(byKey.calculated_input).toBe("0.0995 SOL");
    expect(byKey.platform_fee).toContain("0.02%");
    expect(byKey.fee_mint).toBe(WSOL);
    expect(byKey.ata_rent).toContain("0.00203928 SOL");
    expect(byKey.slippage).toContain("0%");
    expect(byKey.network_fee).toContain("0.000006 SOL");
    expect(byKey.total_cost).toContain("0.0995 SOL +");
  });

  it("revalidates the stored order before /execute and refuses an order that no longer covers the minimum", async () => {
    fresh();
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    await as(db, svc, "update payments set quote = jsonb_set(quote, '{invoice,worstCaseUsdcBaseUnits}', '\"4974999\"') where reference = $1", [r.payment.reference]);
    const sig = bs58.encode(new Uint8Array(64).fill(7));
    void sig;
    const res = await executePayment(deps.payments, {
      userId: IDS.payer,
      reference: r.payment.reference,
      requestId: r.requestId as string,
      signedTransaction: r.transaction as string,
      idempotencyKey: key(),
    });
    expect(res).toMatchObject({ ok: false, status: 409, error: "order_insufficient" });
    expect(execute).not.toHaveBeenCalled();
    expect((await payments.get(r.payment.reference))?.payment_status).toBe("failed");
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("open");
  });

  it("works without a balance reader only where none is configured (tests); production wires one", async () => {
    fresh({ balance: null });
    const r = ok(await payInvoice((await invoice()).reference));
    expect(r.quote!.invoice!.spendableBaseUnits).toBeNull();
  });
});

describe("normal Pay keeps the sender entered amount", () => {
  it("uses the typed amount, never calculates and requires one", async () => {
    fresh();
    const ref = ok(await resolveRecipient(deps, IDS.payer, "shop")).recipient.reference;
    const target = { kind: "recipient" as const, reference: ref };
    const r = ok(await createTargetOrder(deps, { payer: { userId: IDS.payer, wallet: PAYER_WALLET }, target, inputMint: WSOL, inputAmountBaseUnits: 123_456_789n, idempotencyKey: key() }));
    expect(order.mock.calls[0][0]).toMatchObject({ amount: "123456789" });
    expect(r.payment.inputAmountBaseUnits).toBe("123456789");
    expect(r.quote?.invoice).toBeUndefined();
    expect(r.requirement).toBeUndefined();
    const missing = await createTargetOrder(deps, { payer: { userId: IDS.payer, wallet: PAYER_WALLET }, target, inputMint: WSOL, idempotencyKey: key() });
    expect(missing).toMatchObject({ ok: false, status: 422, error: "amount_required" });
  });
});
