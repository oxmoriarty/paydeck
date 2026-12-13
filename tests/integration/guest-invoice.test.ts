import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";

vi.mock("server-only", () => ({}));

// Route level tests run the real route handlers over PGlite. Everything else is a labelled double.
const h = vi.hoisted(() => ({ deps: null as unknown, user: null as { id: string } | null, limits: null as unknown }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://app.example", RATE_LIMIT_SECRET: "test-secret-of-sufficient-length-1234" }) }));
vi.mock("@/server/invoices", () => ({
  targetDeps: () => h.deps,
  invoiceStore: () => (h.deps as { invoices: { store: unknown } }).invoices.store,
  directory: {},
}));
vi.mock("@/server/payments", () => ({
  PaymentsNotConfigured: class extends Error {},
  paymentDeps: () => (h.deps as { payments: unknown }).payments,
  walletForUser: async () => null,
}));
// The Paydeck passkey check applies only to embedded wallet accounts. The accounts in these tests use external wallets.
vi.mock("@/server/embedded", () => ({ walletKindStrict: async () => "external", walletKindFor: async () => "external" }));
vi.mock("@/server/services/session", () => ({ currentUser: async () => h.user }));
vi.mock("@/server/services/rate-limit-store", () => ({ rateLimitStore: () => h.limits }));

import { POST as executeRoute } from "@/app/api/payments/execute/route";
import { POST as guestOrder } from "@/app/api/public/invoices/[reference]/payment-order/route";
import { GET as publicInvoice } from "@/app/api/public/invoices/[reference]/route";
import { POST as accountOrder } from "@/app/api/payments/order/route";
import { POST as resolveRoute } from "@/app/api/recipients/resolve/route";
import { createInvoice } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { createGuestInvoiceOrder, currentQuote, INVOICE_UNAVAILABLE } from "@/lib/payments/guest-invoice";
import { DIRECT_ROUTER, executePayment, reconcilePayment, type PaymentDeps } from "@/lib/payments/service";
import { guestInvoiceOrderSchema } from "@/lib/payments/schemas";
import { PaymentStore } from "@/lib/payments/store";
import type { Directory, TargetDeps } from "@/lib/payments/targets";
import { MemoryRateLimitStore } from "@/lib/security/rate-limit";
import { MemoryAdminLimitStore } from "@/lib/security/admin-rate-limit";
import { setAdminLimitStoreForTests } from "@/server/admin/guard";
import { deriveAta } from "@/lib/solana/ata";
import { RpcError } from "@/lib/solana/rpc";
import { parseTransaction } from "@/lib/solana/transaction";
import { addr, finalizedTx, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

const GUEST = addr(41);
const GUEST_2 = addr(42);
const svc = { role: "service_role" } as const;
const RATES: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: Date.now(), endpoint: "fixture" };

let db: PGlite;
let payments: PaymentStore;
let invoices: InvoiceStore;
let rpc: FakeRpc;
let getOrder: ReturnType<typeof vi.fn>;
let jupiterExecute: ReturnType<typeof vi.fn>;
let checkEligibility: ReturnType<typeof vi.fn>;
let deps: TargetDeps;
let keyN = 0;
let sigN = 0;
let walletSig = new Uint8Array(64);
let SIG = "";
const key = () => `idem-key-${++keyN}-abcdefgh`;

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: addr(11), recipient: RECIPIENT, other: addr(60) });
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
});

const funded = async (wallet = GUEST, amount = 10_000_000n) => {
  rpc.tokenAccounts.set(await deriveAta(wallet, TOKEN_PROGRAM, USDC), { mint: USDC, owner: wallet, amount, state: "initialized" });
};

beforeEach(async () => {
  sigN += 1;
  walletSig = new Uint8Array(64).fill(sigN);
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  getOrder = vi.fn(async () => {
    throw new Error("Jupiter must not be called for guest checkout");
  });
  jupiterExecute = vi.fn(async () => {
    throw new Error("Jupiter must not be called for guest checkout");
  });
  checkEligibility = vi.fn(async () => {
    throw new Error("Token eligibility must not be consulted for guest checkout");
  });
  const pay: PaymentDeps = {
    store: payments,
    rpc,
    jupiter: { getOrder: getOrder as never, execute: jupiterExecute as never },
    market: { checkEligibility: checkEligibility as never },
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
  };
  const directory: Directory = { byUsername: async () => null, byUserId: async () => null };
  deps = {
    payments: pay,
    invoices: { store: invoices, fx: { usdRates: async () => ({ ...RATES, fetchedAt: Date.now() }) }, toleranceBps: 0 },
    directory,
    secret: "test-secret-of-sufficient-length-1234",
  };
  h.deps = deps;
  h.user = null;
  h.limits = new MemoryRateLimitStore();
  setAdminLimitStoreForTests(new MemoryAdminLimitStore());
  await funded();
});

const merchantInvoice = async (over: Partial<Parameters<typeof createInvoice>[1]> = {}) =>
  ok(await createInvoice(deps.invoices, { merchantUserId: IDS.recipient, accountType: "merchant", description: "Order", amount: "5.00", currency: "USD", ...over })).invoice;

const order = (invoiceReference: string, over: Partial<Parameters<typeof createGuestInvoiceOrder>[1]> = {}) =>
  createGuestInvoiceOrder(deps, { invoiceReference, payerWallet: GUEST, idempotencyKey: key(), ...over });

function sign(tx: string, sig = walletSig): string {
  const bytes = Buffer.from(tx, "base64");
  bytes.set(sig, 1);
  return bytes.toString("base64");
}

const submit = (r: { payment: { reference: string }; transaction: string | null; requestId: string | null }, over: Record<string, unknown> = {}) =>
  executePayment(deps.payments, {
    userId: null,
    guestWallet: GUEST,
    reference: r.payment.reference,
    requestId: r.requestId as string,
    signedTransaction: sign(r.transaction as string),
    idempotencyKey: key(),
    ...over,
  });

const finalizeFor = async (reference: string, wallet = GUEST) => {
  rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: wallet, recipient: RECIPIENT, inputMint: USDC, inputBefore: "10000000", inputAfter: "5000000", usdcAfter: "5000000" }));
  return reconcilePayment(deps.payments, reference);
};

const post = (url: string, body: unknown, origin = "https://app.example") =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
const ctxFor = (reference: string) => ({ params: Promise.resolve({ reference }) });

describe("guest order service: USDC direct transfer only", () => {
  it("builds a direct USDC transfer to the invoice wallet snapshot without Jupiter or token eligibility", async () => {
    const inv = await merchantInvoice();
    const r = ok(await order(inv.reference));
    expect(getOrder).not.toHaveBeenCalled();
    expect(checkEligibility).not.toHaveBeenCalled();
    expect(r.recipient).toEqual({ merchantName: "Shop Ltd", wallet: RECIPIENT });
    expect(r.amountUsdcBaseUnits).toBe("5000000");
    const row = await payments.get(r.payment.reference);
    expect(row).toMatchObject({
      payer_user_id: null,
      payer_wallet_address: GUEST,
      recipient_wallet_address: RECIPIENT,
      input_mint: USDC,
      output_mint: USDC,
      jupiter_router: DIRECT_ROUTER,
      invoice_id: inv.id,
      payment_status: "awaiting_signature",
    });
    const tx = parseTransaction(r.transaction as string);
    expect(tx.accountKeys[0]).toBe(GUEST);
    expect(tx.accountKeys).toContain(await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC));
    // TransferChecked (12) of exactly the invoice amount, 6 decimals.
    const data = Buffer.from(r.transaction as string, "base64");
    const amountLe = Buffer.alloc(8);
    amountLe.writeBigUInt64LE(5_000_000n);
    expect(data.includes(Buffer.concat([Buffer.from([12]), amountLe, Buffer.from([6])]))).toBe(true);
  });

  it("refuses any other mint, before any chain or provider call", async () => {
    const inv = await merchantInvoice();
    const r = await order(inv.reference, { inputMint: addr(77) });
    expect(r).toMatchObject({ ok: false, status: 422, error: "guest_usdc_only" });
    expect(getOrder).not.toHaveBeenCalled();
    expect(ok(await order(inv.reference, { inputMint: USDC })).payment.reference).toBeTruthy();
  });

  it("the request schema accepts only the wallet, optional USDC mint and key: recipient, currency, tolerance and status are refused", () => {
    const base = { payerWallet: GUEST, idempotencyKey: "idem-key-1-abcdefgh" };
    expect(guestInvoiceOrderSchema.safeParse(base).success).toBe(true);
    for (const extra of [{ recipient: RECIPIENT }, { recipientWallet: RECIPIENT }, { currency: "NGN" }, { toleranceBps: 100 }, { status: "paid" }, { invoiceId: "x" }, { merchantWallet: RECIPIENT }]) {
      expect(guestInvoiceOrderSchema.safeParse({ ...base, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("ignores a payer supplied amount: the order always carries the invoice amount", async () => {
    const inv = await merchantInvoice();
    const res = await guestOrder(post("https://app.example/x", { payerWallet: GUEST, inputMint: USDC, inputAmountBaseUnits: "1", idempotencyKey: key() }), ctxFor(inv.reference));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.amountUsdcBaseUnits).toBe("5000000");
    expect((await payments.get(body.payment.reference))?.input_amount_base_units).toBe("5000000");
  });

  it("checks the guest's spendable USDC: missing, short, frozen or foreign accounts are refused", async () => {
    const inv = await merchantInvoice();
    const ata = await deriveAta(GUEST, TOKEN_PROGRAM, USDC);
    rpc.tokenAccounts.clear();
    expect(await order(inv.reference)).toMatchObject({ ok: false, status: 422, error: "insufficient_usdc" });
    await funded(GUEST, 4_999_999n);
    expect(await order(inv.reference)).toMatchObject({ ok: false, error: "insufficient_usdc" });
    rpc.tokenAccounts.set(ata, { mint: USDC, owner: GUEST, amount: 9_000_000n, state: "frozen" });
    expect(await order(inv.reference)).toMatchObject({ ok: false, error: "insufficient_usdc" });
    rpc.tokenAccounts.set(ata, { mint: USDC, owner: addr(99), amount: 9_000_000n, state: "initialized" });
    expect(await order(inv.reference)).toMatchObject({ ok: false, error: "insufficient_usdc" });
    await funded(GUEST, 5_000_000n);
    expect(ok(await order(inv.reference)).payment.status).toBe("awaiting_signature");
  });

  it("reports an unavailable network without creating a payment", async () => {
    const inv = await merchantInvoice();
    rpc.down = true;
    expect(await order(inv.reference)).toMatchObject({ ok: false, status: 503, error: "chain_unavailable" });
  });

  it("adds a recipient account creation instruction only when the merchant USDC account is missing", async () => {
    const inv = await merchantInvoice();
    rpc.ataExists = true;
    const exists = ok(await order(inv.reference));
    rpc.ataExists = false;
    const missing = ok(await order(inv.reference));
    expect(parseTransaction(missing.transaction as string).accountKeys.length).toBeGreaterThan(parseTransaction(exists.transaction as string).accountKeys.length);
  });

  it("replays an idempotency key without a second payment, and rejects a reused key for another invoice", async () => {
    const a = await merchantInvoice();
    const b = await merchantInvoice();
    const k = key();
    const first = ok(await order(a.reference, { idempotencyKey: k }));
    const again = ok(await order(a.reference, { idempotencyKey: k }));
    expect(again.replayed).toBe(true);
    expect(again.payment.reference).toBe(first.payment.reference);
    expect(again.transaction).toBe(first.transaction);
    expect(await order(b.reference, { idempotencyKey: k })).toMatchObject({ ok: false, error: "idempotency_conflict" });
  });

  it("replaying an order stored in the pre-quote shape asks for a fresh order instead of returning a broken quote", async () => {
    const inv = await merchantInvoice();
    const k = key();
    const first = ok(await order(inv.reference, { idempotencyKey: k }));
    await db.query("update payments set quote = $1::jsonb where reference = $2", [JSON.stringify({ kind: "direct_usdc_transfer", amountUsdcBaseUnits: "5000000", recipientAccountCreated: false }), first.payment.reference]);
    expect(await order(inv.reference, { idempotencyKey: k })).toMatchObject({ ok: false, status: 409, error: "order_outdated" });
    expect(currentQuote({ kind: "direct_usdc_transfer" })).toBeUndefined();
    expect(currentQuote(null)).toBeUndefined();
  });

  it("a guest cannot pay their own merchant wallet", async () => {
    const inv = await merchantInvoice();
    expect(await order(inv.reference, { payerWallet: RECIPIENT })).toMatchObject({ ok: false, error: "self_payment" });
  });
});

describe("guest enumeration protection", () => {
  it("unknown, draft, expired, cancelled and paid invoices all give one identical answer", async () => {
    const draft = ok(await createInvoice(deps.invoices, { merchantUserId: IDS.recipient, accountType: "merchant", description: "d", amount: "5.00", currency: "USD", draft: true })).invoice;
    const expired = await merchantInvoice();
    await as(db, svc, "update invoices set expires_at = now() - interval '1 second' where id = $1", [expired.id]);
    const cancelled = await merchantInvoice();
    await invoices.cancelInvoice(cancelled.reference, IDS.recipient);
    const paid = await merchantInvoice();
    const placed = ok(await order(paid.reference));
    ok(await submit(placed));
    ok(await finalizeFor(placed.payment.reference));
    expect((await invoices.getInvoice(paid.reference))?.status).toBe("paid");

    const expected = JSON.stringify(INVOICE_UNAVAILABLE());
    for (const reference of ["inv_" + "z".repeat(24), draft.reference, expired.reference, cancelled.reference, paid.reference]) {
      expect(JSON.stringify(await order(reference))).toBe(expected);
      const route = await guestOrder(post("https://app.example/x", { payerWallet: GUEST, idempotencyKey: key() }), ctxFor(reference));
      expect(route.status).toBe(404);
      expect(await route.json()).toEqual({ error: "invoice_unavailable", message: "This invoice is not available." });
      const read = await publicInvoice(new Request("https://app.example/x"), ctxFor(reference));
      expect(read.status).toBe(404);
      expect(await read.json()).toEqual({ error: "invoice_unavailable", message: "This invoice is not available." });
    }
    // A malformed reference looks the same too.
    const bad = await guestOrder(post("https://app.example/x", { payerWallet: GUEST, idempotencyKey: key() }), ctxFor("nope"));
    expect(bad.status).toBe(404);
  });

  it("the public read returns only the safe projection for a payable invoice", async () => {
    const inv = await merchantInvoice();
    const res = await publicInvoice(new Request("https://app.example/x"), ctxFor(inv.reference));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    for (const secret of [RECIPIENT, IDS.recipient, inv.id, "shop"]) expect(text).not.toContain(secret);
    expect(text).toContain("Shop Ltd");
  });

  it("the public order endpoint is rate limited per address and per reference, and refuses cross site calls", async () => {
    const inv = await merchantInvoice();
    const call = (headers: Record<string, string> = {}) =>
      guestOrder(new Request("https://app.example/x", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.example", ...headers }, body: JSON.stringify({ payerWallet: GUEST, idempotencyKey: key() }) }), ctxFor(inv.reference));
    vi.stubEnv("VERCEL", "1");
    const sameIp = { "x-vercel-forwarded-for": "203.0.113.9" };
    expect((await call(sameIp)).status).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await call(sameIp)).status);
    vi.unstubAllEnvs();
    expect(statuses).toContain(429);
    expect((await guestOrder(post("https://app.example/x", { payerWallet: GUEST, idempotencyKey: key() }, "https://evil.example"), ctxFor(inv.reference))).status).toBe(403);
  });
});

describe("public payment-order limits (decision 6)", () => {
  const call = (reference: string, wallet: string, headers: Record<string, string> = {}) =>
    guestOrder(
      new Request("https://app.example/x", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.example", ...headers }, body: JSON.stringify({ payerWallet: wallet, idempotencyKey: key() }) }),
      ctxFor(reference),
    );
  const ipHeader = (a: string) => ({ "x-vercel-forwarded-for": a });

  it("rejected invoices (unknown, cancelled) never use up a real payer's allowance", async () => {
    vi.stubEnv("VERCEL", "1");
    const cancelled = await merchantInvoice();
    await invoices.cancelInvoice(cancelled.reference, IDS.recipient);
    const inv = await merchantInvoice();
    for (let i = 0; i < 25; i++) {
      expect((await call(i % 2 ? cancelled.reference : "inv_" + "z".repeat(24), GUEST, ipHeader("203.0.113.9"))).status).toBe(404);
    }
    expect((await call(inv.reference, GUEST, ipHeader("203.0.113.9"))).status).toBe(200);
    vi.unstubAllEnvs();
  });

  it("limits per trusted IP across wallets, and a spoofed x-forwarded-for does not help", async () => {
    vi.stubEnv("VERCEL", "1");
    const inv = await merchantInvoice();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await call(inv.reference, addr(60 + i), { ...ipHeader("203.0.113.10"), "x-forwarded-for": `198.51.100.${i}` })).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
    // A different IP is unaffected.
    expect((await call(inv.reference, addr(90), ipHeader("203.0.113.11"))).status).not.toBe(429);
    vi.unstubAllEnvs();
  });

  it("naming a payer's wallet from many IPs cannot lock that payer out, and an abusive IP does not drain the invoice backstop", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN", "25");
    const inv = await merchantInvoice();
    // Ten different IPs each name the victim's wallet: no wallet bucket, so none is limited.
    for (let i = 0; i < 10; i++) expect((await call(inv.reference, GUEST, ipHeader(`203.0.113.${100 + i}`))).status).not.toBe(429);
    // One IP hammers far past its own limit. Denied calls do not charge the invoice backstop (25, 20 used).
    for (let i = 0; i < 40; i++) await call(inv.reference, addr(130 + (i % 5)), ipHeader("203.0.115.1"));
    expect((await call(inv.reference, GUEST, ipHeader("203.0.113.200"))).status).not.toBe(429);
    vi.unstubAllEnvs();
  });

  it("per invoice backstop (120) applies across many callers and the limit is configurable", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN", "3");
    const inv = await merchantInvoice();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await call(inv.reference, addr(120 + i), ipHeader(`203.0.114.${i}`))).status);
    expect(statuses.slice(0, 3)).not.toContain(429);
    expect(statuses.slice(3)).toEqual([429, 429]);
    vi.unstubAllEnvs();
  });

  it("fails closed when the shared limiter is unavailable", async () => {
    const inv = await merchantInvoice();
    setAdminLimitStoreForTests({ consume: async () => { throw new Error("down"); } });
    expect((await call(inv.reference, GUEST)).status).toBe(503);
  });
});

describe("execute route credentials (decision 7)", () => {
  const exec = (body: Record<string, unknown>) => executeRoute(post("https://app.example/api/payments/execute", { idempotencyKey: key(), ...body }));
  const placed = async () => {
    const inv = await merchantInvoice();
    const o = ok(await order(inv.reference));
    return { reference: o.payment.reference, requestId: o.requestId as string, signedTransaction: sign(o.transaction as string) };
  };

  it("no session and no guest proof is 401 for existing and non-existing references alike", async () => {
    const p = await placed();
    const real = await exec(p);
    const fake = await exec({ ...p, reference: "pay_" + "z".repeat(24) });
    expect(real.status).toBe(401);
    expect(fake.status).toBe(401);
    expect(await real.json()).toEqual(await fake.json());
    expect((await exec({})).status).toBe(401);
  });

  it("credentials that do not match get the uniform 404, existing or not", async () => {
    const p = await placed();
    const wrongWallet = await exec({ ...p, guestWallet: addr(77) });
    const missing = await exec({ ...p, reference: "pay_" + "z".repeat(24), guestWallet: GUEST });
    expect(wrongWallet.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await wrongWallet.json()).toEqual(await missing.json());
    h.user = { id: IDS.payer };
    expect((await exec(p)).status).toBe(404); // signed in as someone who is not the payer of a guest order
  });

  it("valid guest proof proceeds", async () => {
    const p = await placed();
    const res = await exec({ ...p, guestWallet: GUEST });
    expect(res.status).toBe(200);
    expect((await res.json()).payment.reference).toBe(p.reference);
  });
});

describe("guest execution and verification", () => {
  it("sends through RPC (never Jupiter), verifies the finalized transfer independently, then marks the invoice Paid", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    const out = ok(await submit(placed));
    expect(out.payment.status).toBe("confirming");
    expect(rpc.sent).toHaveLength(1);
    expect(jupiterExecute).not.toHaveBeenCalled();
    // The send alone proves nothing.
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("processing");
    const settled = ok(await finalizeFor(placed.payment.reference));
    expect(settled.payment).toMatchObject({ status: "confirmed", verification: "verified", receivedUsdcBaseUnits: "5000000" });
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("paid");
  });

  it("the same execute key is idempotent: one broadcast", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    const k = key();
    ok(await submit(placed, { idempotencyKey: k }));
    ok(await submit(placed, { idempotencyKey: k }));
    expect(rpc.sent).toHaveLength(1);
  });

  it("a different message than the ordered transfer is refused and nothing is broadcast", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    const tampered = Buffer.from(placed.transaction as string, "base64");
    tampered[tampered.length - 3] ^= 0xff;
    const r = await submit(placed, { signedTransaction: sign(tampered.toString("base64")) });
    expect(r).toMatchObject({ ok: false, status: 422, error: "order_binding" });
    expect(rpc.sent).toHaveLength(0);
  });

  it("a transaction signed by someone other than the guest wallet is refused", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    const unsigned = await submit(placed, { signedTransaction: placed.transaction });
    expect(unsigned).toMatchObject({ ok: false });
    expect(rpc.sent).toHaveLength(0);
  });

  it("duplicate signature protection: one signature cannot back two payments", async () => {
    const a = await merchantInvoice();
    const b = await merchantInvoice();
    const first = ok(await order(a.reference));
    const second = ok(await order(b.reference));
    ok(await submit(first));
    // Same payer, merchant, amount and blockhash give the same message, so the same signature would fit.
    const r = await submit(second);
    expect(r).toMatchObject({ ok: false, status: 409, error: "signature_in_use" });
    expect(rpc.sent).toHaveLength(1);
  });

  it("a payment cannot be executed twice after it left awaiting signature", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    ok(await submit(placed));
    expect(await submit(placed)).toMatchObject({ ok: false, status: 409, error: "not_awaiting_signature" });
    expect(rpc.sent).toHaveLength(1);
  });

  it("a failed broadcast is ambiguous, not failed or paid: the chain decides", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    rpc.sendError = new RpcError("rpc_error");
    const r = ok(await submit(placed));
    expect(r.payment.status).toBe("confirming");
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("processing");
    // The wallet may have broadcast it itself. Finality is still what counts.
    rpc.sendError = null;
    const settled = ok(await finalizeFor(placed.payment.reference));
    expect(settled.payment.status).toBe("confirmed");
  });

  it("an on chain result that paid the wrong place never settles", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    ok(await submit(placed));
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: GUEST, recipient: addr(90), inputMint: USDC, inputBefore: "10000000", inputAfter: "5000000", usdcAfter: "5000000" }));
    const r = ok(await reconcilePayment(deps.payments, placed.payment.reference));
    expect(r.payment.status).not.toBe("confirmed");
    expect((await invoices.getInvoice(inv.reference))?.status).not.toBe("paid");
  });

  it("a second guest cannot read or run another guest's payment as an account holder", async () => {
    const inv = await merchantInvoice();
    await funded(GUEST_2);
    const placed = ok(await order(inv.reference, { payerWallet: GUEST_2 }));
    expect((await payments.get(placed.payment.reference))?.payer_wallet_address).toBe(GUEST_2);
    // Another wallet's signature does not fit this order.
    expect(await submit(placed, { signedTransaction: placed.transaction })).toMatchObject({ ok: false });
  });

  it("an order that expired before signing cannot be sent", async () => {
    const inv = await merchantInvoice();
    const placed = ok(await order(inv.reference));
    await as(db, svc, "update payments set order_expires_at = now() - interval '1 second' where reference = $1", [placed.payment.reference]);
    expect(await submit(placed)).toMatchObject({ ok: false, status: 410 });
    expect(rpc.sent).toHaveLength(0);
  });
});

describe("protected functionality and swap paths stay account only", () => {
  it("unauthenticated normal pay, username lookup and swap orders return 401", async () => {
    const inv = await merchantInvoice();
    const o = await accountOrder(post("https://app.example/x", { invoiceReference: inv.reference, inputMint: addr(77), inputAmountBaseUnits: "1", idempotencyKey: key() }));
    expect(o.status).toBe(401);
    const resolve = await resolveRoute(post("https://app.example/x", { username: "shop" }));
    expect(resolve.status).toBe(401);
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("the swap engine refuses a payer without an account, so no guest swap exists", async () => {
    const { createOrder } = await import("@/lib/payments/service");
    const r = await createOrder(deps.payments, {
      payer: { userId: null, wallet: GUEST },
      recipient: { userId: IDS.recipient, wallet: RECIPIENT },
      inputMint: addr(77),
      inputAmountBaseUnits: 1n,
      idempotencyKey: key(),
    });
    expect(r).toMatchObject({ ok: false, status: 401 });
    expect(getOrder).not.toHaveBeenCalled();
  });
});
