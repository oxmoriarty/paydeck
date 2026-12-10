import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { createInvoice, createPaymentRequest } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { executePayment, reconcilePayment, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { createTargetOrder, resolveRecipient, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { toPublicInvoice } from "@/lib/invoices/types";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, finalizedTx, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb, expectDenied } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Everything here runs against PGlite with the real migrations. Jupiter, RPC and CoinGecko are labelled doubles. */
const SECRET = "test-secret-of-sufficient-length-1234";
const GUEST_WALLET = addr(41);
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
let sigN = 0;
const key = () => `idem-key-${++keyN}-abcdefgh`;

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

function market() {
  return new MarketService({
    client: {
      tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL })], [token(WSOL)]),
      topSolanaPools: async () => poolsResponse([]),
      exchangeRates: async () => ({ data: { rates: {} } }) as never,
    },
    fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
  });
}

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

const OTHER_WALLET = addr(60);
beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER_WALLET });
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
});

let walletSig = new Uint8Array(64);
let SIG = "";
function fresh(over: { toleranceBps?: number } = {}) {
  sigN += 1;
  walletSig = new Uint8Array(64).fill(sigN);
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  order = vi.fn(async (p: { inputMint: string; amount: string; taker?: string; receiver?: string }) =>
    orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, recipient: p.receiver }),
  );
  execute = vi.fn();
  const pay: PaymentDeps = {
    store: payments,
    rpc,
    jupiter: { getOrder: order as never, execute: execute as never },
    market: market(),
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
  };
  deps = {
    payments: pay,
    invoices: { store: invoices, fx: { usdRates: async () => ({ ...RATES, fetchedAt: Date.now() }) }, toleranceBps: over.toleranceBps ?? 0 },
    directory: directory(),
    secret: SECRET,
  };
}

function sign(tx: string): string {
  const bytes = Buffer.from(tx, "base64");
  bytes.set(walletSig, 1);
  return bytes.toString("base64");
}

const merchantInvoice = async (over: Partial<Parameters<typeof createInvoice>[1]> = {}) =>
  ok(await createInvoice(deps.invoices, { merchantUserId: IDS.recipient, accountType: "merchant", description: "Order", amount: "5.00", currency: "USD", ...over })).invoice;

const payInvoice = (reference: string, over: Partial<Parameters<typeof createTargetOrder>[1]> = {}) =>
  createTargetOrder(deps, {
    payer: { userId: null, wallet: GUEST_WALLET },
    target: { kind: "invoice", reference },
    inputMint: WSOL,
    inputAmountBaseUnits: 100_000_000n,
    idempotencyKey: key(),
    ...over,
  });

async function submit(r: { payment: { reference: string }; transaction: string | null; requestId: string | null }, userId: string | null = null) {
  execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG } });
  return executePayment(deps.payments, {
    userId,
    reference: r.payment.reference,
    requestId: r.requestId as string,
    signedTransaction: sign(r.transaction as string),
    idempotencyKey: key(),
  });
}

async function finalize(reference: string, usdcAfter: string, wallet = RECIPIENT) {
  rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: GUEST_WALLET, recipient: wallet, usdcAfter }));
  return reconcilePayment(deps.payments, reference);
}

describe("roles", () => {
  it("only merchant accounts can create invoices (service and database)", async () => {
    fresh();
    const r = await createInvoice(deps.invoices, { merchantUserId: IDS.payer, accountType: "personal", description: "x", amount: "5.00", currency: "USD" });
    expect(r).toMatchObject({ ok: false, status: 403, error: "merchant_only" });
    // Defense in depth: even a bypassed service check cannot create an invoice for a personal account.
    await expect(
      invoices.createInvoice({
        reference: "inv_bypass", merchant_user_id: IDS.payer, description: "x", amount_minor: "500", currency_code: "USD",
        settlement_target_usdc_base_units: "5000000", minimum_settlement_usdc_base_units: "5000000", expires_at: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).rejects.toThrow();
  });

  it("computes the target and minimum on the server, with conservative defaults", async () => {
    fresh();
    const inv = await merchantInvoice({ amount: "5.00" });
    expect(inv).toMatchObject({ status: "open", settlement_target_usdc_base_units: "5000000", minimum_settlement_usdc_base_units: "5000000", currency_code: "USD" });
    const withTolerance = (fresh({ toleranceBps: 100 }), await merchantInvoice({ amount: "5.00" }));
    expect(withTolerance.minimum_settlement_usdc_base_units).toBe("4950000");
    fresh();
  });

  it("supports NGN and EUR denominated invoices and a 15 minute default expiry", async () => {
    fresh();
    const ngn = await merchantInvoice({ amount: "7500.00", currency: "NGN" });
    expect(ngn.settlement_target_usdc_base_units).toBe("5000000");
    const eur = await merchantInvoice({ amount: "4.50", currency: "EUR" });
    expect(eur.settlement_target_usdc_base_units).toBe("5000000");
    const mins = (Date.parse(ngn.expires_at) - Date.now()) / 60_000;
    expect(mins).toBeGreaterThan(14);
    expect(mins).toBeLessThanOrEqual(15);
  });

  it("all four account type combinations can pay by username", async () => {
    fresh();
    // payer is personal, shop is merchant, other is personal. Add a second merchant for merchant to merchant.
    const m2 = "00000000-0000-4000-8000-0000000000d1";
    await db.query("insert into auth.users (id, email) values ($1, 'm2@example.test')", [m2]);
    await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ($1,'shop2','shop2','merchant')", [m2]);
    await as(db, svc, "insert into wallets (user_id, address, verified_at) values ($1,$2,now())", [m2, addr(70)]);
    const combos: [string, string][] = [["payer", "shop"], ["payer", "other"], ["shop", "payer"], ["shop", "shop2"]];
    const wallets: Record<string, string> = { payer: PAYER, shop: RECIPIENT, other: OTHER_WALLET, shop2: addr(70) };
    const ids: Record<string, string> = { payer: IDS.payer, shop: IDS.recipient, other: IDS.other, shop2: m2 };
    for (const [from, to] of combos) {
      const resolved = ok(await resolveRecipient(deps, ids[from], to));
      const r = ok(await createTargetOrder(deps, {
        payer: { userId: ids[from], wallet: wallets[from] },
        target: { kind: "recipient", reference: resolved.recipient.reference },
        inputMint: WSOL, inputAmountBaseUnits: 100_000_000n, idempotencyKey: key(),
      }));
      expect((await payments.get(r.payment.reference))?.recipient_wallet_address).toBe(wallets[to]);
    }
  });
});

describe("recipient resolution", () => {
  it("returns display data and a reference, never a wallet", async () => {
    fresh();
    const r = ok(await resolveRecipient(deps, IDS.payer, "SHOP"));
    expect(r.recipient).toMatchObject({ username: "shop", accountType: "merchant", businessName: "Shop Ltd" });
    expect(JSON.stringify(r)).not.toContain(RECIPIENT);
  });

  it("gives the same answer for unknown, own and wallet less accounts (no enumeration)", async () => {
    fresh();
    await db.query("insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000e1', 'nw@example.test')");
    await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ('00000000-0000-4000-8000-0000000000e1','nowallet','nowallet','personal')");
    const a = await resolveRecipient(deps, IDS.payer, "nobodyhere");
    const b = await resolveRecipient(deps, IDS.payer, "nowallet");
    const c = await resolveRecipient(deps, IDS.payer, "payer");
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(a).toMatchObject({ ok: false, status: 404, error: "recipient_unavailable" });
  });

  it("re-resolves the wallet at order time and rejects forged or expired references", async () => {
    fresh();
    const base = { payer: { userId: IDS.payer, wallet: PAYER }, inputMint: WSOL, inputAmountBaseUnits: 100_000_000n };
    const forged = await createTargetOrder(deps, { ...base, target: { kind: "recipient", reference: `rcp_${"a".repeat(30)}.${"b".repeat(43)}` }, idempotencyKey: key() });
    expect(forged).toMatchObject({ ok: false, error: "recipient_reference_invalid" });
    const past = { ...deps, now: () => Date.now() + 3_600_000 };
    const ref = ok(await resolveRecipient(deps, IDS.payer, "shop")).recipient.reference;
    expect(await createTargetOrder(past, { ...base, target: { kind: "recipient", reference: ref }, idempotencyKey: key() })).toMatchObject({ error: "recipient_reference_invalid" });
  });

  it("guests cannot send username payments or use requests", async () => {
    fresh();
    const ref = ok(await resolveRecipient(deps, IDS.payer, "shop")).recipient.reference;
    const r = await createTargetOrder(deps, { payer: { userId: null, wallet: GUEST_WALLET }, target: { kind: "recipient", reference: ref }, inputMint: WSOL, inputAmountBaseUnits: 1n, idempotencyKey: key() });
    expect(r).toMatchObject({ ok: false, status: 401 });
    expect(order).not.toHaveBeenCalled();
  });
});

describe("guest invoice checkout", () => {
  it("creates an order for the merchant wallet from the invoice, with no account", async () => {
    fresh();
    const inv = await merchantInvoice();
    const r = ok(await payInvoice(inv.reference));
    expect(order).toHaveBeenCalledWith(expect.objectContaining({ taker: GUEST_WALLET, receiver: RECIPIENT }));
    const row = await payments.get(r.payment.reference);
    expect(row).toMatchObject({ payer_user_id: null, payer_wallet_address: GUEST_WALLET, recipient_wallet_address: RECIPIENT, invoice_id: inv.id });
    expect(r.requirement).toMatchObject({ targetUsdcBaseUnits: "5000000", minimumUsdcBaseUnits: "5000000", expectedUsdcBaseUnits: "5991920" });
  });

  it("a guest can execute, and the guest is not allowed to touch an account holder's payment", async () => {
    fresh();
    const inv = await merchantInvoice();
    const r = ok(await payInvoice(inv.reference));
    expect(ok(await submit(r)).payment.status).toBe("confirming");

    // An account holder's payment cannot be executed by a guest or by another user.
    const ref = ok(await resolveRecipient(deps, IDS.payer, "shop")).recipient.reference;
    const mine = ok(await createTargetOrder(deps, { payer: { userId: IDS.payer, wallet: PAYER }, target: { kind: "recipient", reference: ref }, inputMint: WSOL, inputAmountBaseUnits: 100_000_000n, idempotencyKey: key() }));
    expect(await submit(mine, null)).toMatchObject({ ok: false, status: 404 });
    expect(await submit(mine, IDS.other)).toMatchObject({ ok: false, status: 404 });
  });

  it("the public projection of the guest invoice exposes no private data", async () => {
    fresh();
    const inv = await merchantInvoice();
    const text = JSON.stringify(toPublicInvoice((await invoices.getInvoice(inv.reference))!, Date.now()));
    for (const secret of [RECIPIENT, IDS.recipient, inv.id, "shop\""]) expect(text).not.toContain(secret);
  });

  it("an unknown invoice reference is a 404 and guests cannot read invoice rows or call server functions", async () => {
    fresh();
    expect(await payInvoice("inv_" + "z".repeat(24))).toMatchObject({ ok: false, status: 404 });
    const inv = await merchantInvoice();
    expect(await as(db, { role: "anon" }, "select 1 from invoices where reference = $1", [inv.reference].slice(0, 1)).catch(() => "denied")).toBe("denied");
    await expectDenied(as(db, { role: "anon" }, "select public.get_invoice($1)", [inv.reference]));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select public.merchant_sales($1, 10)", [IDS.recipient]));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select public.create_invoice('{}'::jsonb)"));
  });
});

describe("amount rules and settlement", () => {
  it("rejects an order whose expected USDC is below the invoice minimum, and flags worst case risk", async () => {
    fresh();
    const big = await merchantInvoice({ amount: "7.00" });
    expect(await payInvoice(big.reference)).toMatchObject({ ok: false, status: 422, error: "amount_below_requirement" });
    // Quote expects 5.99, threshold is 5.90. A minimum of 5.95 is met in expectation only.
    const mid = await merchantInvoice({ amount: "5.95" });
    const r = ok(await payInvoice(mid.reference));
    expect(r.requirement).toMatchObject({ worstCaseMeetsMinimum: false });
    const safe = await merchantInvoice({ amount: "5.00" });
    expect(ok(await payInvoice(safe.reference)).requirement).toMatchObject({ worstCaseMeetsMinimum: true });
  });

  it("exact payment: Paid, and a second payment is refused", async () => {
    fresh();
    const inv = await merchantInvoice({ amount: "5.00" });
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("processing");
    const done = ok(await finalize(r.payment.reference, "5000000"));
    expect(done.payment.status).toBe("confirmed");
    const after = await invoices.getInvoice(inv.reference);
    expect(after).toMatchObject({ status: "paid", consumed_by_payment_id: expect.any(String) });
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, status: 409, error: "invoice_unavailable" });
  });

  it("underpaid: payment is received, invoice is Underpaid and consumed, no top up", async () => {
    fresh();
    const inv = await merchantInvoice({ amount: "5.00" });
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    const done = ok(await finalize(r.payment.reference, "4999999"));
    expect(done.payment).toMatchObject({ status: "confirmed", receivedUsdcBaseUnits: "4999999" });
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("underpaid");
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, error: "invoice_unavailable" });
    const receipt = await invoices.receipt(r.payment.reference);
    expect(receipt?.invoice).toMatchObject({ status: "underpaid", excess_usdc_base_units: "0", consumed_by_this_payment: true });
  });

  it("overpaid: Paid, excess recorded, merchant keeps the full output", async () => {
    fresh();
    const inv = await merchantInvoice({ amount: "5.00" });
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    ok(await finalize(r.payment.reference, "5600000"));
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("paid");
    const receipt = await invoices.receipt(r.payment.reference);
    expect(receipt?.payment.output_usdc_value).toBe("5600000");
    expect(receipt?.invoice?.excess_usdc_base_units).toBe("600000");
  });

  it("with a configured tolerance the minimum decides Paid versus Underpaid", async () => {
    fresh({ toleranceBps: 100 });
    const inv = await merchantInvoice({ amount: "5.00" }); // target 5000000, minimum 4950000
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    ok(await finalize(r.payment.reference, "4950000"));
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("paid");
    fresh({ toleranceBps: 100 });
    const inv2 = await merchantInvoice({ amount: "5.00" });
    const r2 = ok(await payInvoice(inv2.reference));
    await submit(r2);
    ok(await finalize(r2.payment.reference, "4949999"));
    expect((await invoices.getInvoice(inv2.reference))?.status).toBe("underpaid");
  });
});

describe("expiry, cancellation and concurrency", () => {
  const expireNow = (id: string) => as(db, svc, "update invoices set expires_at = now() - interval '1 second' where id = $1", [id]);

  it("an expired invoice cannot be ordered and shows as Expired", async () => {
    fresh();
    const inv = await merchantInvoice();
    await expireNow(inv.id);
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, status: 409, error: "invoice_unavailable" });
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("expired");
  });

  it("an order placed before expiry cannot be submitted after expiry, and nothing is sent to Jupiter", async () => {
    fresh();
    const inv = await merchantInvoice();
    const r = ok(await payInvoice(inv.reference));
    await expireNow(inv.id);
    const out = await submit(r);
    expect(out).toMatchObject({ ok: false, status: 409, error: "target_unavailable" });
    expect(execute).not.toHaveBeenCalled();
    expect((await payments.get(r.payment.reference))?.payment_status).toBe("failed");
  });

  it("a payment submitted before expiry still reconciles and settles after the invoice expires", async () => {
    fresh();
    const inv = await merchantInvoice();
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    await expireNow(inv.id);
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("processing");
    ok(await finalize(r.payment.reference, "5000000"));
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("paid");
  });

  it("a failed attempt releases the invoice for another payer", async () => {
    fresh();
    const inv = await merchantInvoice();
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: GUEST_WALLET, err: { InstructionError: [1, "Custom"] } }));
    expect(ok(await reconcilePayment(deps.payments, r.payment.reference)).payment.status).toBe("failed");
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("open");
    ok(await payInvoice(inv.reference));
  });

  it("merchant can cancel an open invoice but not one with a payment in flight, and only the owner can", async () => {
    fresh();
    const a = await merchantInvoice();
    expect((await invoices.cancelInvoice(a.reference, IDS.other)).outcome).toBe("not_found");
    expect((await invoices.cancelInvoice(a.reference, IDS.recipient)).outcome).toBe("cancelled");
    expect(await payInvoice(a.reference)).toMatchObject({ ok: false, error: "invoice_unavailable" });

    const b = await merchantInvoice();
    const r = ok(await payInvoice(b.reference));
    await submit(r);
    expect((await invoices.cancelInvoice(b.reference, IDS.recipient)).outcome).toBe("in_flight");
  });

  it("concurrent submissions for one invoice: exactly one is sent, the others are refused before Jupiter", async () => {
    fresh();
    const inv = await merchantInvoice();
    const a = ok(await payInvoice(inv.reference, { payer: { userId: null, wallet: GUEST_WALLET } }));
    const b = ok(await payInvoice(inv.reference, { payer: { userId: null, wallet: addr(42) } }));
    const c = ok(await payInvoice(inv.reference, { payer: { userId: null, wallet: addr(43) } }));
    const results = await Promise.all([a, b, c].map((x, i) => db.query("select 1").then(() => payments.recordSubmission(x.payment.reference, bs58.encode(new Uint8Array(64).fill(200 + i + sigN))))));
    const applied = results.filter((r) => r?.applied);
    const blocked = results.filter((r) => r?.blocked === "invoice_unavailable");
    expect(applied).toHaveLength(1);
    expect(blocked).toHaveLength(2);
  });

  it("if two payments race on chain, the second is escalated and never attached to the invoice", async () => {
    fresh();
    const inv = await merchantInvoice();
    const first = ok(await payInvoice(inv.reference));
    // Force a second in flight payment for the same invoice, as would happen if the lock were bypassed.
    const second = ok(await payInvoice(inv.reference, { payer: { userId: null, wallet: addr(44) } }));
    await submit(first);
    ok(await finalize(first.payment.reference, "5000000"));
    // Superuser bypass, only to simulate a race that the database lock would normally prevent.
    await db.exec("alter table payments disable trigger payments_guard");
    await db.query("update payments set payment_status = 'submitted', transaction_signature = $2 where reference = $1", [second.payment.reference, bs58.encode(new Uint8Array(64).fill(250))]);
    await db.exec("alter table payments enable trigger payments_guard");
    const s = await payments.settle(second.payment.reference, 5_000_000n);
    expect(s?.outcome).toBe("invoice_conflict");
    expect(s?.payment.payment_status).toBe("requires_review");
    const inv2 = await invoices.getInvoice(inv.reference);
    expect(inv2?.status).toBe("paid");
    expect(inv2?.consumed_by_payment_id).toBe((await payments.get(first.payment.reference))?.id);
  });
});

describe("payment requests", () => {
  const request = async (over: Partial<Parameters<typeof createPaymentRequest>[1]> = {}) =>
    ok(await createPaymentRequest(deps.invoices, { requesterUserId: IDS.other, payerUsername: "payer", amountMode: "fiat", currency: "USD", amount: "5.00", description: "Lunch", ...over })).request;
  const payReq = (reference: string, userId: string, wallet: string, username: string) =>
    createTargetOrder(deps, { payer: { userId, wallet, username }, target: { kind: "request", reference }, inputMint: WSOL, inputAmountBaseUnits: 100_000_000n, idempotencyKey: key() });

  it("supports the four expiry choices and a 24 hour default", async () => {
    fresh();
    const hours = async (expiry?: "15m" | "1h" | "24h" | "7d") => (Date.parse((await request({ expiry })).expires_at) - Date.now()) / 3_600_000;
    expect(await hours()).toBeCloseTo(24, 1);
    expect(await hours("15m")).toBeCloseTo(0.25, 1);
    expect(await hours("1h")).toBeCloseTo(1, 1);
    expect(await hours("7d")).toBeCloseTo(168, 0);
  });

  it("only the addressed payer can pay, the requester receives, and a paid request is single use", async () => {
    fresh();
    const req = await request();
    expect(await payReq(req.reference, IDS.recipient, RECIPIENT, "shop")).toMatchObject({ ok: false, status: 403, error: "request_not_for_you" });
    const r = ok(await payReq(req.reference, IDS.payer, PAYER, "payer"));
    expect((await payments.get(r.payment.reference))).toMatchObject({ recipient_user_id: IDS.other, recipient_wallet_address: OTHER_WALLET, payment_request_id: req.id });
    await submit(r, IDS.payer);
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: PAYER, recipient: OTHER_WALLET, usdcAfter: "5000000" }));
    ok(await reconcilePayment(deps.payments, r.payment.reference));
    expect((await invoices.getRequest(req.reference))?.status).toBe("paid");
    expect(await payReq(req.reference, IDS.payer, PAYER, "payer")).toMatchObject({ ok: false, error: "request_unavailable" });
  });

  it("an expired request cannot be paid", async () => {
    fresh();
    const req = await request();
    await as(db, svc, "update payment_requests set expires_at = now() - interval '1 second' where id = $1", [req.id]);
    expect(await payReq(req.reference, IDS.payer, PAYER, "payer")).toMatchObject({ ok: false, status: 409, error: "request_unavailable" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("expired");
  });

  it("enforces the requested amount like an invoice and validates input", async () => {
    fresh();
    const big = await request({ amount: "9.00" });
    expect(await payReq(big.reference, IDS.payer, PAYER, "payer")).toMatchObject({ ok: false, error: "amount_below_requirement" });
    expect(await createPaymentRequest(deps.invoices, { requesterUserId: IDS.other, payerUsername: null, amountMode: "fiat", currency: "BTC", amount: "1", description: null })).toMatchObject({ ok: false, error: "unsupported_currency" });
    expect(await createPaymentRequest(deps.invoices, { requesterUserId: IDS.other, payerUsername: null, amountMode: "token", currency: "USDC", amount: "0", description: null })).toMatchObject({ ok: false, error: "invalid_amount" });
    const usdc = await request({ amountMode: "token", currency: "USDC", amount: "5" });
    ok(await payReq(usdc.reference, IDS.payer, PAYER, "payer"));
  });

  it("an open link request (no named payer) can be paid by any signed in account, never by a guest", async () => {
    fresh();
    const req = await request({ payerUsername: null });
    ok(await payReq(req.reference, IDS.recipient, RECIPIENT, "shop"));
    expect(await createTargetOrder(deps, { payer: { userId: null, wallet: GUEST_WALLET }, target: { kind: "request", reference: req.reference }, inputMint: WSOL, inputAmountBaseUnits: 1n, idempotencyKey: key() })).toMatchObject({ ok: false, status: 401 });
  });

  it("RLS: the requester and addressed payer can read, an unrelated user cannot", async () => {
    fresh();
    const req = await request();
    const read = (userId: string) => as(db, { role: "authenticated", userId }, "select reference from payment_requests where id = $1", [req.id]);
    expect(await read(IDS.other)).toHaveLength(1);
    expect(await read(IDS.payer)).toHaveLength(1);
    expect(await read(IDS.recipient)).toHaveLength(0);
    expect(await as(db, { role: "anon" }, "select 1 from payment_requests").catch(() => [])).toHaveLength(0);
  });
});

describe("merchant sales, receipts and activity", () => {
  it("sales count only verified received payments and show excess and underpayment", async () => {
    fresh();
    const before = await invoices.sales(IDS.recipient);
    const paid = await merchantInvoice({ amount: "5.00" });
    const r = ok(await payInvoice(paid.reference));
    await submit(r);
    ok(await finalize(r.payment.reference, "5300000"));
    const pending = await merchantInvoice({ amount: "5.00" });
    ok(await payInvoice(pending.reference));
    const sales = await invoices.sales(IDS.recipient);
    expect(BigInt(sales.summary.received_usdc_base_units) - BigInt(before.summary.received_usdc_base_units)).toBe(5_300_000n);
    expect(sales.summary.paid_invoices - before.summary.paid_invoices).toBe(1);
    const row = sales.invoices.find((i) => i.reference === paid.reference);
    expect(row).toMatchObject({ status: "paid", received_usdc_base_units: "5300000", excess_usdc_base_units: "300000", payment_reference: r.payment.reference });
    expect(sales.invoices.find((i) => i.reference === pending.reference)).toMatchObject({ status: "open", received_usdc_base_units: null });
  });

  it("sales are scoped to the merchant", async () => {
    fresh();
    const other = await invoices.sales(IDS.payer);
    expect(other.invoices).toHaveLength(0);
    expect(other.summary.received_usdc_base_units).toBe("0");
  });

  it("receipt has no signed payload or evidence and activity lists participants only", async () => {
    fresh();
    const inv = await merchantInvoice();
    const r = ok(await payInvoice(inv.reference));
    await submit(r);
    ok(await finalize(r.payment.reference, "5000000"));
    const receipt = await invoices.receipt(r.payment.reference);
    expect(receipt).toMatchObject({ recipient_business_name: "Shop Ltd", payer_username: null, invoice: { description: "Order" } });
    expect(Object.keys(receipt?.payment ?? {})).not.toContain("order_transaction");
    expect(Object.keys(receipt?.payment ?? {})).not.toContain("execute_evidence");
    const merchantActivity = await invoices.activity(IDS.recipient, 200);
    expect(merchantActivity.find((a) => a.reference === r.payment.reference)).toMatchObject({ direction: "received", counterparty_username: null });
    expect((await invoices.activity(IDS.other, 200)).find((a) => a.reference === r.payment.reference)).toBeUndefined();
  });
});

describe("upgrade to merchant", () => {
  it("upgrades a personal account once, in one transaction", async () => {
    fresh();
    const id = "00000000-0000-4000-8000-0000000000f1";
    await db.query("insert into auth.users (id, email) values ($1, 'up@example.test')", [id]);
    await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ($1,'upgrader','upgrader','personal')", [id]);
    expect((await invoices.upgradeToMerchant(id, "Upgrader Co")).outcome).toBe("upgraded");
    expect((await invoices.upgradeToMerchant(id, "Again")).outcome).toBe("already_merchant");
    const r = ok(await createInvoice(deps.invoices, { merchantUserId: id, accountType: "merchant", description: "x", amount: "1.00", currency: "USD" }));
    expect(r.invoice.business_name).toBe("Upgrader Co");
  });
});
