import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { JupiterError } from "@/lib/jupiter/client";
import { createPaymentRequest } from "@/lib/invoices/service";
import { evaluateSettlement } from "@/lib/invoices/settlement";
import { InvoiceStore } from "@/lib/invoices/store";
import { MarketService } from "@/lib/market/service";
import { createOrder, executePayment, reconcilePayment, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { addr, finalizedTx, PAYER, RECIPIENT, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, newPayment, pgliteRpc, seedUsers } from "./payments-harness";

const svc = { role: "service_role" } as const;
let db: PGlite;
let store: PaymentStore;
let invoices: InvoiceStore;
let n = 0;

beforeAll(async () => {
  db = await createDb();
  store = new PaymentStore(pgliteRpc(db));
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
});

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

async function forceSubmitted(ref: string) {
  await db.exec("alter table payments disable trigger payments_guard");
  await db.query("update payments set payment_status = 'submitted', transaction_signature = $2, submitted_at = now(), order_transaction = null where reference = $1", [ref, sigOf(100 + ++n)]);
  await db.exec("alter table payments enable trigger payments_guard");
  return ref;
}

async function invoiceFor(target: number, minimum: number, bps: number | null) {
  const inv = await invoices.createInvoice({
    reference: `inv_p6_${++n}`,
    merchant_user_id: IDS.recipient,
    description: "Phase 6",
    amount_minor: "1000",
    currency_code: "USD",
    settlement_target_usdc_base_units: String(target),
    minimum_settlement_usdc_base_units: String(minimum),
    ...(bps === null ? {} : { settlement_tolerance_bps: bps }),
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  return inv;
}

async function paymentFor(target: { invoiceId?: string; requestId?: string }, required?: { target: number; minimum: number }) {
  const ref = `pay_p6_${++n}`;
  const body = {
    ...newPayment({ reference: ref, recipient_wallet_address: RECIPIENT }),
    invoice_id: target.invoiceId ?? null,
    payment_request_id: target.requestId ?? null,
    required_target_usdc_base_units: required ? String(required.target) : null,
    required_minimum_usdc_base_units: required ? String(required.minimum) : null,
  };
  const created = await as<{ r: { rejected?: string } }>(db, svc, "select public.create_payment($1::jsonb) as r", [JSON.stringify(body)]);
  expect(created[0].r.rejected).toBeUndefined();
  return forceSubmitted(ref);
}

async function requestFor(amount = "1.000000") {
  const req = ok(await createPaymentRequest({ store: invoices }, { requesterUserId: IDS.recipient, payerUsername: null, amountMode: "token", currency: "USDC", amount, description: null })).request;
  return req;
}

describe("invoice settlement with the 50 bps tolerance (SQL)", () => {
  it("records expected, actual, tolerance and minimum, and pays at exactly 99.5%", async () => {
    const inv = await invoiceFor(1_000_000, 995_000, 50);
    const ref = await paymentFor({ invoiceId: inv.id });
    const r = await store.settle(ref, 995_000n, { signature: "s", evidence: { swapInput: "1" } });
    expect(r).toMatchObject({ outcome: "settled", invoice_status: "paid", settlement_result: "paid" });
    expect(r?.settlement).toMatchObject({ target_kind: "invoice", expected_usdc: "1000000", actual_usdc: "995000", tolerance_bps: 50, minimum_usdc: "995000", result: "paid", excess_usdc: "0" });
    expect((r?.settlement as { verification: unknown }).verification).toMatchObject({ evidence: { swapInput: "1" } });
    const row = await db.query<{ settlement_evidence: { actual_usdc: string } }>("select settlement_evidence from payments where reference = $1", [ref]);
    expect(row.rows[0].settlement_evidence.actual_usdc).toBe("995000");
  });

  it("is Underpaid one base unit below the minimum and the invoice is terminal (no top-up, no auto refund)", async () => {
    const inv = await invoiceFor(1_000_000, 995_000, 50);
    const ref = await paymentFor({ invoiceId: inv.id });
    const r = await store.settle(ref, 994_999n);
    expect(r).toMatchObject({ outcome: "settled", invoice_status: "underpaid", settlement_result: "underpaid" });
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("underpaid");
    const refunds = await db.query<{ n: string }>("select count(*)::text as n from refunds");
    expect(refunds.rows[0].n).toBe("0");
    const second = await as<{ r: { rejected?: string } }>(db, svc, "select public.create_payment($1::jsonb) as r", [JSON.stringify({ ...newPayment({ reference: `pay_top_${++n}`, recipient_wallet_address: RECIPIENT }), invoice_id: inv.id })]);
    expect(second[0].r.rejected).toBe("invoice_unavailable");
  });

  it("accepts overpayment as Paid and records the excess", async () => {
    const inv = await invoiceFor(1_000_000, 995_000, 50);
    const r = await store.settle(await paymentFor({ invoiceId: inv.id }), 1_500_000n);
    expect(r).toMatchObject({ invoice_status: "paid" });
    expect(r?.settlement).toMatchObject({ excess_usdc: "500000" });
  });

  it("refuses a zero or negative verified amount", async () => {
    const inv = await invoiceFor(1_000_000, 995_000, 50);
    const ref = await paymentFor({ invoiceId: inv.id });
    await expect(store.settle(ref, 0n)).rejects.toMatchObject({ code: "db_error" });
    await expect(store.settle(ref, -5n)).rejects.toMatchObject({ code: "db_error" });
    expect((await store.get(ref))?.payment_status).toBe("submitted");
  });

  it("SQL and the TypeScript rule agree around the boundary and with rounding", async () => {
    for (const [target, bps] of [[1_000_000n, 50], [1_000_001n, 50], [199n, 50], [5_000_000n, 0], [123_456_789n, 100]] as const) {
      const check = evaluateSettlement(target, target, bps);
      for (const actual of [check.minimumUsdcBaseUnits - 1n, check.minimumUsdcBaseUnits, target, target + 7n]) {
        if (actual <= 0n) continue;
        const inv = await invoiceFor(Number(target), Number(check.minimumUsdcBaseUnits), bps);
        const r = await store.settle(await paymentFor({ invoiceId: inv.id }), actual);
        expect(r?.invoice_status, `${target} ${bps} ${actual}`).toBe(evaluateSettlement(target, actual, bps).outcome);
      }
    }
  });
});

describe("payment request settlement (SQL)", () => {
  it("applies the minimum to requests: exact is Paid and evidence is recorded with zero tolerance", async () => {
    const req = await requestFor();
    const ref = await paymentFor({ requestId: req.id }, { target: 1_000_000, minimum: 1_000_000 });
    const r = await store.settle(ref, 1_000_000n);
    expect(r).toMatchObject({ outcome: "settled", settlement_result: "paid" });
    expect(r?.settlement).toMatchObject({ target_kind: "request", tolerance_bps: 0, minimum_usdc: "1000000", expected_usdc: "1000000" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("paid");
  });

  it("a request is never expired while its payment is in flight, so a late settlement still marks it Paid", async () => {
    const req = await requestFor();
    const ref = await paymentFor({ requestId: req.id }, { target: 1_000_000, minimum: 1_000_000 });
    await db.query("update payment_requests set expires_at = now() - interval '1 minute' where id = $1", [req.id]);
    expect((await invoices.getRequest(req.reference))?.status).toBe("pending");
    const r = await store.settle(ref, 1_000_000n);
    expect(r).toMatchObject({ outcome: "settled", settlement_result: "paid" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("paid");
  });

  it("a request settled below its minimum is Underpaid, not Paid, and cannot be paid again", async () => {
    const req = await requestFor();
    const ref = await paymentFor({ requestId: req.id }, { target: 1_000_000, minimum: 1_000_000 });
    const r = await store.settle(ref, 999_999n);
    expect(r).toMatchObject({ outcome: "settled", settlement_result: "underpaid" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("underpaid");
    const again = await as<{ r: { rejected?: string } }>(db, svc, "select public.create_payment($1::jsonb) as r", [JSON.stringify({ ...newPayment({ reference: `pay_again_${++n}`, recipient_wallet_address: RECIPIENT }), payment_request_id: req.id })]);
    expect(again[0].r.rejected).toBe("request_unavailable");
  });

  it("a request payment without a server fixed minimum goes to review, never Paid", async () => {
    const req = await requestFor();
    const ref = await paymentFor({ requestId: req.id });
    const r = await store.settle(ref, 5_000_000n);
    expect(r?.outcome).toBe("minimum_unknown");
    expect(r?.payment).toMatchObject({ payment_status: "requires_review", failure_code: "verification_minimum_unknown" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("pending");
  });

  it("only the service role can call settle_payment, and amounts only come from its argument", async () => {
    await expect(as(db, { role: "authenticated", userId: IDS.payer }, "select public.settle_payment('x', 1)")).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, "select public.settle_payment('x', 1)")).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
// Service level: the verified on-chain amount drives settlement for requests and invoices
// ---------------------------------------------------------------------------

let rpc: FakeRpc;
let deps: PaymentDeps;
let execute: ReturnType<typeof vi.fn>;
let walletSig = new Uint8Array(64);
let SIG = "";
let keyN = 0;
const key = () => `p6-key-${++keyN}-abcdefgh`;

function freshDeps() {
  n += 1;
  walletSig = new Uint8Array(64).fill(1 + (n % 200));
  walletSig[63] = 200 + (keyN % 50);
  walletSig[62] = n % 256;
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  execute = vi.fn();
  deps = {
    store,
    rpc,
    jupiter: {
      getOrder: (async (p: { inputMint: string; amount: string; taker?: string; receiver?: string }) => orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, recipient: p.receiver })) as never,
      execute: execute as never,
    },
    market: new MarketService({
      client: {
        tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL })], [token(WSOL)]),
        topSolanaPools: async () => poolsResponse([]),
        exchangeRates: async () => ({ data: { rates: {} } }) as never,
      },
      fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
    }),
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
  };
}
const sign = (tx: string) => {
  const bytes = Buffer.from(tx, "base64");
  bytes.set(walletSig, 1);
  return bytes.toString("base64");
};

async function placeRequestPayment(minimum: bigint) {
  const req = await requestFor("5.000000");
  const order = ok(
    await createOrder(deps, {
      payer: { userId: IDS.payer, wallet: PAYER },
      recipient: { userId: IDS.recipient, wallet: RECIPIENT },
      inputMint: WSOL,
      inputAmountBaseUnits: 100_000_000n,
      idempotencyKey: key(),
      paymentRequestId: req.id,
      requirement: { targetUsdcBaseUnits: 5_000_000n, minimumUsdcBaseUnits: minimum },
    }),
  );
  return { req, order };
}
const submit = (order: { payment: { reference: string }; transaction: string | null; requestId: string | null }) =>
  executePayment(deps, { userId: IDS.payer, reference: order.payment.reference, requestId: order.requestId as string, signedTransaction: sign(order.transaction as string), idempotencyKey: key() });

describe("request payments use verified on-chain USDC", () => {
  it("stores the minimum from the server requirement and settles from the measured amount, not Jupiter's", async () => {
    freshDeps();
    const { req, order } = await placeRequestPayment(5_000_000n);
    const stored = await db.query<{ t: string; m: string }>("select required_target_usdc_base_units::text as t, required_minimum_usdc_base_units::text as m from payments where reference = $1", [order.payment.reference]);
    expect(stored.rows[0]).toEqual({ t: "5000000", m: "5000000" });
    execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG, totalOutputAmount: "9999999999" } });
    await submit(order);
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "4999999" }));
    const r = ok(await reconcilePayment(deps, order.payment.reference));
    expect(r.payment).toMatchObject({ status: "confirmed", receivedUsdcBaseUnits: "4999999" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("underpaid");
  });

  it("an exact on-chain amount marks the request paid and stores verification evidence", async () => {
    freshDeps();
    const { req, order } = await placeRequestPayment(5_000_000n);
    execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG } });
    await submit(order);
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5000000" }));
    ok(await reconcilePayment(deps, order.payment.reference));
    expect((await invoices.getRequest(req.reference))?.status).toBe("paid");
    const ev = await db.query<{ settlement_evidence: { verification: { evidence: Record<string, string> } } }>("select settlement_evidence from payments where reference = $1", [order.payment.reference]);
    expect(ev.rows[0].settlement_evidence.verification.evidence).toMatchObject({ usdcReceived: "5000000", swapInput: "100000000", feeLamports: "5000", usdcMint: USDC });
  });

  it("an ambiguous execute response is reconciled from the chain and still gets the minimum check", async () => {
    freshDeps();
    const { req, order } = await placeRequestPayment(5_000_000n);
    execute.mockRejectedValueOnce(new JupiterError("timeout"));
    expect(ok(await submit(order)).payment.status).toBe("confirming");
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "4000000" }));
    expect(ok(await reconcilePayment(deps, order.payment.reference)).payment).toMatchObject({ status: "confirmed", receivedUsdcBaseUnits: "4000000" });
    expect((await invoices.getRequest(req.reference))?.status).toBe("underpaid");
  });

  it("missing transaction data goes to Requires Review, not Paid, and settles once complete evidence exists", async () => {
    freshDeps();
    const { req, order } = await placeRequestPayment(5_000_000n);
    execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG } });
    await submit(order);
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5000000", omit: ["fee"] }));
    const r = ok(await reconcilePayment(deps, order.payment.reference));
    expect(r.payment.status).toBe("requires_review");
    expect((await store.get(order.payment.reference))?.failure_code).toBe("verification_insufficient_missing_fee");
    expect((await invoices.getRequest(req.reference))?.status).toBe("pending");
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5000000" }));
    expect(ok(await reconcilePayment(deps, order.payment.reference)).payment.status).toBe("confirmed");
  });

  it("a swap input above the order's authorized amount is never Paid", async () => {
    freshDeps();
    const { req, order } = await placeRequestPayment(5_000_000n);
    execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG } });
    await submit(order);
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5000000", swapLamports: 900_000_000 }));
    const r = ok(await reconcilePayment(deps, order.payment.reference));
    expect(r.payment).toMatchObject({ status: "requires_review", verification: "mismatch" });
    expect((await store.get(order.payment.reference))?.failure_code).toBe("verification_input_exceeds_authorized");
    expect((await invoices.getRequest(req.reference))?.status).toBe("pending");
  });

  it("a duplicate signature cannot be attached to a second payment", async () => {
    freshDeps();
    const a = await placeRequestPayment(5_000_000n);
    await submit(a.order);
    const b = await placeRequestPayment(5_000_000n);
    await expect(store.recordSubmission(b.order.payment.reference, SIG)).rejects.toMatchObject({ code: "unique_violation" });
  });
});
