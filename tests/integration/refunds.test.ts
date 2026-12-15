import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { PaymentStore } from "@/lib/payments/store";
import { createRefund, reconcileRefund, reconcileStaleRefunds, submitRefund, type RefundDeps } from "@/lib/refunds/service";
import { RefundStore } from "@/lib/refunds/store";
import { parseTransaction } from "@/lib/solana/transaction";
import { deriveAta } from "@/lib/solana/ata";
import { BLOCKHASH, OTHER, PAYER, RECIPIENT, refundTx, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb, expectDenied } from "./db-harness";
import { FakeRpc, IDS, newPayment, pgliteRpc, seedInvoice, seedUsers } from "./payments-harness";

/** PGlite with the real migrations. The RPC is a labelled double. No chain, no funds. */
const svc = { role: "service_role" } as const;
let db: PGlite;
let payments: PaymentStore;
let refunds: RefundStore;
let rpc: FakeRpc;
let deps: RefundDeps;
let n = 0;

/** Links a plain fixture payment to an invoice. The order field guard is switched off for this one update only. */
async function linkInvoice([reference, invoiceId]: [string, string]) {
  await db.exec("alter table payments disable trigger payments_guard");
  await db.query("update payments set invoice_id = $2 where reference = $1", [reference, invoiceId]);
  await db.exec("alter table payments enable trigger payments_guard");
}

beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  refunds = new RefundStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
});

function fresh() {
  rpc = new FakeRpc();
  rpc.ataExists = true;
  deps = { refunds, payments, rpc, config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM } };
}

/** A confirmed, verified payment of `amount` USDC base units from PAYER to the merchant. */
async function confirmedPayment(amount = 5_000_000n, over: Partial<Parameters<typeof newPayment>[0]> = {}) {
  const k = ++n;
  const reference = `pay_refund_${k}`;
  // Refunds exist only for invoice payments, so the default payment belongs to an invoice. Pass invoice_id: null for a Normal Pay payment.
  await payments.createPayment(newPayment({ reference, payer_wallet_address: PAYER, recipient_wallet_address: RECIPIENT, ...over }));
  if (!("invoice_id" in over)) await linkInvoice([reference, await seedInvoice(db, `inv_refund_${k}`)]);
  await payments.recordSubmission(reference, sigOf(100 + k));
  const r = await payments.settle(reference, amount);
  expect(r?.outcome).toBe("settled");
  return reference;
}

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};
const make = (paymentReference: string, amountBaseUnits: bigint | "full", merchantUserId = IDS.recipient) =>
  createRefund(deps, { merchantUserId, paymentReference, amountBaseUnits });

let sigN = 200;
async function sign(reference: string, signatureNo = ++sigN) {
  const sig = sigOf(signatureNo);
  const row = await refunds.get(reference);
  rpc.finalize(sig, await refundTx({ signature: sig, amount: BigInt(row!.refund.amount_usdc_base_units), blockhash: row!.refund.recent_blockhash! }));
  return sig;
}

describe("createRefund, invoice payments only", () => {
  it("refuses a Normal Pay payment (no invoice) with refund_not_allowed, and writes no refund", async () => {
    fresh();
    const pay = await confirmedPayment(5_000_000n, { invoice_id: null });
    const r = await make(pay, 1_000_000n);
    expect(r).toMatchObject({ ok: false, status: 409, error: "refund_not_allowed", message: "Only invoice payments can be refunded." });
    expect(await refunds.forPayment(pay)).toMatchObject({ refunds: [] });
    expect(await make(pay, "full")).toMatchObject({ ok: false, error: "refund_not_allowed" });
  });

  it("SQL create_refund rejects a payment with no invoice even if the application check is bypassed", async () => {
    fresh();
    const pay = await confirmedPayment(5_000_000n, { invoice_id: null });
    await expect(
      as(db, svc, "select public.create_refund($1, $2, 1000000, 'ref_noinv_1', $3, 1, now() + interval '1 minute')", [pay, IDS.recipient, BLOCKHASH]),
    ).rejects.toThrow(/refund_not_allowed/);
    expect(await refunds.forPayment(pay)).toMatchObject({ refunds: [] });
  });

  it("still refunds an invoice payment", async () => {
    fresh();
    const pay = await confirmedPayment();
    ok(await make(pay, 1_000_000n));
  });
});

describe("createRefund", () => {
  it("builds a transaction that sends USDC from the merchant wallet to the verified payer wallet", async () => {
    fresh();
    const pay = await confirmedPayment();
    const r = ok(await make(pay, 2_000_000n));
    const tx = parseTransaction(r.transaction);
    expect(r.signerWallet).toBe(RECIPIENT);
    expect(r.destinationWallet).toBe(PAYER);
    expect(tx.accountKeys[0]).toBe(RECIPIENT);
    expect(tx.accountKeys).toContain(await deriveAta(PAYER, TOKEN_PROGRAM, USDC));
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    expect(r.refund).toMatchObject({ status: "pending", amountUsdcBaseUnits: "2000000", destinationWallet: PAYER });
    expect(r.refundableAfterBaseUnits).toBe("3000000");
    expect(r.accountCreationLamports).toBeNull();
  });

  it("includes the account creation rent when the payer has no USDC account", async () => {
    fresh();
    rpc.ataExists = true;
    const pay = await confirmedPayment();
    rpc.accountExists = async (a: string) => a !== (await deriveAta(PAYER, TOKEN_PROGRAM, USDC));
    const r = ok(await make(pay, 1_000_000n));
    expect(r.accountCreationLamports).toBe("2039280");
    expect(parseTransaction(r.transaction).accountKeys).toContain("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  });

  it("supports a full refund of the verified received amount", async () => {
    fresh();
    const pay = await confirmedPayment(7_654_321n);
    const r = ok(await make(pay, "full"));
    expect(r.refund.amountUsdcBaseUnits).toBe("7654321");
    expect(r.refundableAfterBaseUnits).toBe("0");
  });

  it("never allows refunds above what was received, including in flight and confirmed refunds", async () => {
    fresh();
    const pay = await confirmedPayment(5_000_000n);
    expect(await make(pay, 5_000_001n)).toMatchObject({ ok: false, status: 409, error: "exceeds_refundable" });
    const a = ok(await make(pay, 3_000_000n));
    // the pending refund reserves its amount
    expect(await make(pay, 2_000_001n)).toMatchObject({ ok: false, error: "exceeds_refundable" });
    const b = ok(await make(pay, 2_000_000n));
    expect(await make(pay, "full")).toMatchObject({ ok: false, error: "nothing_refundable" });
    expect(b.refundableAfterBaseUnits).toBe("0");
    expect(a.refund.reference).not.toBe(b.refund.reference);
  });

  it("returns the same not found for payments of other merchants and unknown references", async () => {
    fresh();
    const pay = await confirmedPayment();
    expect(await make(pay, 1n, IDS.other)).toMatchObject({ ok: false, status: 404, error: "not_found" });
    expect(await make("pay_does_not_exist_12345", 1n)).toMatchObject({ ok: false, status: 404, error: "not_found" });
    expect(await make(pay, 1n, IDS.payer)).toMatchObject({ ok: false, status: 404 });
  });

  it("refuses payments that are not confirmed and verified", async () => {
    fresh();
    const ref = "pay_refund_unconfirmed";
    await payments.createPayment(newPayment({ reference: ref, payer_wallet_address: PAYER, recipient_wallet_address: RECIPIENT }));
    await linkInvoice([ref, await seedInvoice(db, "inv_refund_unconfirmed")]);
    expect(await make(ref, 1n)).toMatchObject({ ok: false, status: 409, error: "not_refundable" });
    await payments.recordSubmission(ref, sigOf(150));
    expect(await make(ref, 1n)).toMatchObject({ ok: false, status: 409, error: "not_refundable" });
  });

  it("reports unavailable Solana without creating a refund", async () => {
    fresh();
    const pay = await confirmedPayment();
    rpc.down = true;
    expect(await make(pay, 1_000_000n)).toMatchObject({ ok: false, status: 503, error: "rpc_unavailable" });
    expect((await refunds.forPayment(pay))?.refunds).toHaveLength(0);
  });

  it("refuses when the merchant wallet has no USDC account", async () => {
    fresh();
    const pay = await confirmedPayment();
    rpc.ataExists = false;
    rpc.accountExists = async () => false;
    expect(await make(pay, 1_000_000n)).toMatchObject({ ok: false, error: "no_usdc_account" });
  });

  it("rejects an invalid database amount", async () => {
    fresh();
    const pay = await confirmedPayment();
    const r = await refunds.create({ originalReference: pay, merchantUserId: IDS.recipient, amount: 0n, reference: "ref_zero_amount_1234567890", blockhash: BLOCKHASH, lastValidBlockHeight: 1n, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect(r).toEqual({ rejected: "invalid_amount" });
  });
});

describe("submitRefund and verification", () => {
  it("marks a refund refunded only after the finalized transfer matches, and updates the refundable amount", async () => {
    fresh();
    const pay = await confirmedPayment(5_000_000n);
    const c = ok(await make(pay, 2_000_000n));
    const sig = await sign(c.refund.reference);
    const r = ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sig }));
    expect(r.refund).toMatchObject({ status: "confirmed", transactionSignature: sig });
    const summary = await refunds.forPayment(pay);
    expect(summary).toMatchObject({ refunded_usdc_base_units: "2000000", refundable_usdc_base_units: "3000000" });
    // idempotent
    expect(ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: null })).refund.status).toBe("confirmed");
  });

  it("does not trust a reported signature that is not finalized", async () => {
    fresh();
    const pay = await confirmedPayment();
    const c = ok(await make(pay, 1_000_000n));
    const sig = sigOf(++sigN);
    rpc.statuses.set(sig, { confirmationStatus: "confirmed", err: null });
    const r = ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sig }));
    expect(r.refund.status).toBe("submitted");
  });

  it("keeps a refund submitted while the signature is unknown and the blockhash is valid", async () => {
    fresh();
    const pay = await confirmedPayment();
    const c = ok(await make(pay, 1_000_000n));
    const r = ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sigOf(++sigN) }));
    expect(r.refund.status).toBe("submitted");
  });

  it("fails a refund that never landed once the blockhash expired, and frees the amount", async () => {
    fresh();
    const pay = await confirmedPayment(1_000_000n);
    const c = ok(await make(pay, "full"));
    ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sigOf(++sigN) }));
    expect(await make(pay, 1n)).toMatchObject({ ok: false, error: "exceeds_refundable" });
    rpc.blockhashValid = false;
    const r = ok(await reconcileRefund(deps, c.refund.reference));
    expect(r.refund.status).toBe("failed");
    expect(r.refund.failure).toMatch(/did not land/);
    ok(await make(pay, "full"));
  });

  it("sends a transfer with the wrong amount or destination to review and keeps the amount reserved", async () => {
    fresh();
    const pay = await confirmedPayment(5_000_000n);
    const c = ok(await make(pay, 2_000_000n));
    const sig = sigOf(++sigN);
    rpc.finalize(sig, await refundTx({ signature: sig, amount: 4_000_000n, blockhash: BLOCKHASH }));
    const r = ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sig }));
    expect(r.refund.status).toBe("requires_review");
    expect(r.refund.failure).toMatch(/did not match/);
    expect(JSON.stringify(r.refund)).not.toContain("amount_mismatch");
    const summary = await refunds.forPayment(pay);
    expect(summary?.refunded_usdc_base_units).toBe("0");
    expect(summary?.refundable_usdc_base_units).toBe("3000000");
  });

  it("sends a failed on chain refund to failed", async () => {
    fresh();
    const pay = await confirmedPayment();
    const c = ok(await make(pay, 1_000_000n));
    const sig = sigOf(++sigN);
    rpc.finalize(sig, await refundTx({ signature: sig, amount: 1_000_000n, blockhash: BLOCKHASH, err: { InstructionError: [0, "Custom"] } }));
    const r = ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sig }));
    expect(r.refund.status).toBe("failed");
  });

  it("refuses a signature already used by another refund", async () => {
    fresh();
    const pay = await confirmedPayment();
    const a = ok(await make(pay, 1_000_000n));
    const b = ok(await make(pay, 1_000_000n));
    const sig = sigOf(++sigN);
    ok(await submitRefund(deps, { reference: a.refund.reference, merchantUserId: IDS.recipient, signature: sig }));
    expect(await submitRefund(deps, { reference: b.refund.reference, merchantUserId: IDS.recipient, signature: sig })).toMatchObject({ ok: false, error: "signature_in_use" });
  });

  it("only lets the owning merchant submit, and needs a signature for a pending refund", async () => {
    fresh();
    const pay = await confirmedPayment();
    const c = ok(await make(pay, 1_000_000n));
    expect(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.other, signature: sigOf(++sigN) })).toMatchObject({ ok: false, status: 404 });
    expect(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: null })).toMatchObject({ ok: false, error: "signature_required" });
  });

  it("refuses a signature after the signing window and releases the amount", async () => {
    fresh();
    const pay = await confirmedPayment(1_000_000n);
    deps.now = () => Date.now() - 10 * 60_000;
    const c = ok(await make(pay, "full"));
    deps.now = undefined;
    const r = await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sigOf(++sigN) });
    expect(r).toMatchObject({ ok: false, error: "order_expired" });
    expect((await refunds.get(c.refund.reference))?.refund).toMatchObject({ status: "failed", failure_code: "order_expired", transaction_signature: null });
    ok(await make(pay, "full"));
  });

  it("reports verification unavailable when the RPC is down and leaves the state alone", async () => {
    fresh();
    const pay = await confirmedPayment();
    const c = ok(await make(pay, 1_000_000n));
    const sig = await sign(c.refund.reference);
    rpc.down = true;
    const r = ok(await submitRefund(deps, { reference: c.refund.reference, merchantUserId: IDS.recipient, signature: sig }));
    expect(r.verificationUnavailable).toBe(true);
    expect(r.refund.status).toBe("submitted");
    rpc.down = false;
    expect(ok(await reconcileRefund(deps, c.refund.reference)).refund.status).toBe("confirmed");
  });

  it("the sweep picks up expired pending refunds", async () => {
    fresh();
    const pay = await confirmedPayment();
    deps.now = () => Date.now() - 10 * 60_000;
    const c = ok(await make(pay, 1_000_000n));
    deps.now = undefined;
    const sweep = await reconcileStaleRefunds(deps, { idleSeconds: 0, limit: 50 });
    expect(sweep.found).toBeGreaterThan(0);
    expect((await refunds.get(c.refund.reference))?.refund.status).toBe("failed");
  });
});

describe("refund database guarantees", () => {
  it("cannot confirm without the exact verified amount", async () => {
    fresh();
    const pay = await confirmedPayment(5_000_000n);
    const c = ok(await make(pay, 2_000_000n));
    await refunds.recordSubmission(c.refund.reference, IDS.recipient, sigOf(++sigN));
    expect((await refunds.settle(c.refund.reference, 1_999_999n))?.outcome).toBe("mismatch");
    expect((await refunds.get(c.refund.reference))?.refund.status).toBe("requires_review");
    await expect(as(db, svc, "update refunds set status = 'confirmed' where reference = $1", [c.refund.reference])).rejects.toThrow();
  });

  it("cannot settle a refund that was never submitted, or transition to confirmed through the generic transition", async () => {
    fresh();
    const pay = await confirmedPayment();
    const c = ok(await make(pay, 1_000_000n));
    expect((await refunds.settle(c.refund.reference, 1_000_000n))?.outcome).toBe("not_settleable");
    await expect(refunds.transition(c.refund.reference, ["pending"], "confirmed" as never, null)).rejects.toThrow();
  });

  it("clients cannot insert refunds or invoices, only read their own refunds", async () => {
    fresh();
    const pay = await confirmedPayment();
    ok(await make(pay, 1_000_000n));
    const merch = { role: "authenticated", userId: IDS.recipient } as const;
    const payer = { role: "authenticated", userId: IDS.payer } as const;
    const other = { role: "authenticated", userId: IDS.other } as const;
    await expectDenied(as(db, merch, "insert into refunds (original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units) select id, $1, 'w', 1 from payments limit 1", [IDS.recipient]));
    expect((await as(db, merch, "select * from refunds")).length).toBeGreaterThan(0);
    expect((await as(db, payer, "select * from refunds")).length).toBeGreaterThan(0);
    expect(await as(db, other, "select * from refunds")).toHaveLength(0);
  });
});

describe("create_refund on a Send as is payment (database)", () => {
  it("rejects a direct_token payment as not_refundable even when called directly", async () => {
    fresh();
    const reference = await confirmedPayment(5_000_000n, { jupiter_router: "direct_token" });
    const r = await refunds.create({
      originalReference: reference,
      merchantUserId: IDS.recipient,
      amount: 1n,
      reference: "refund_direct_token_1",
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 1n,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(r).toEqual({ rejected: "not_refundable" });
  });
});
