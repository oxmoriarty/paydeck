import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { PaymentStore, StoreError } from "@/lib/payments/store";
import { PAYMENT_STATUSES, TRANSITIONS } from "@/lib/payments/types";
import { addr, sigOf } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { IDS, newPayment, pgliteRpc, seedInvoice, seedUsers } from "./payments-harness";

const svc = { role: "service_role" } as const;
let db: PGlite;
let store: PaymentStore;
let n = 0;

beforeAll(async () => {
  db = await createDb();
  store = new PaymentStore(pgliteRpc(db));
  await seedUsers(db, { payer: addr(1), recipient: addr(2), other: addr(3) });
});

/** Creates a payment and walks it to `submitted` with a unique signature. */
async function submitted(over: Partial<Parameters<typeof newPayment>[0]> = {}) {
  const k = ++n;
  const ref = `pay_ref_${k}`;
  await store.createPayment(newPayment({ reference: ref, ...over }));
  const r = await store.recordSubmission(ref, sigOf(k));
  expect(r?.applied).toBe(true);
  return ref;
}

/**
 * Puts a payment for an invoice into `submitted` by bypassing the Phase 4 submission lock (superuser
 * trigger toggle). Phase 3 settlement must stay safe even if the lock were ever bypassed, so these
 * tests exercise settle_payment directly. The lock itself is tested in phase4.test.ts.
 */
async function placedForInvoice(invoiceId: string) {
  const ref = `pay_inv_${++n}`;
  // invoice_id is immutable after creation, so it is supplied at creation time through SQL.
  const created = await as<{ r: { rejected?: string } }>(db, svc, "select public.create_payment($1::jsonb) as r", [JSON.stringify({ ...newPayment({ reference: ref, recipient_wallet_address: addr(2) }), invoice_id: invoiceId })]);
  expect(created[0].r.rejected).toBeUndefined();
  return ref;
}

async function forceSubmitted(ref: string) {
  await db.exec("alter table payments disable trigger payments_guard");
  await db.query("update payments set payment_status = 'submitted', transaction_signature = $2, submitted_at = now(), order_transaction = null where reference = $1", [ref, sigOf(100 + ++n)]);
  await db.exec("alter table payments enable trigger payments_guard");
  return ref;
}

async function submittedForInvoice(invoiceId: string) {
  return forceSubmitted(await placedForInvoice(invoiceId));
}

describe("transition map", () => {
  it("SQL map equals the TypeScript map for every pair", async () => {
    for (const from of PAYMENT_STATUSES) {
      for (const to of PAYMENT_STATUSES) {
        const rows = await as<{ ok: boolean }>(db, svc, "select public.payment_transition_allowed($1,$2) as ok", [from, to]);
        expect(rows[0].ok, `${from} -> ${to}`).toBe(TRANSITIONS[from].includes(to));
      }
    }
  });
});

describe("create_payment", () => {
  it("creates an awaiting_signature payment with events and string amounts", async () => {
    const p = await store.createPayment(newPayment({ reference: "pay_create_1", input_amount_base_units: "123456789012345678901" }));
    expect(p.payment_status).toBe("awaiting_signature");
    expect(p.verification_status).toBe("unverified");
    expect(p.input_amount_base_units).toBe("123456789012345678901");
    const ev = await as<{ to_status: string }>(db, svc, "select to_status from payment_events e join payments p on p.id = e.payment_id where p.reference = 'pay_create_1' order by e.created_at, e.to_status");
    expect(ev.map((e) => e.to_status).sort()).toEqual(["awaiting_signature", "initiated"]);
  });
});

describe("DB guards", () => {
  it("rejects invalid transitions, even for the service role", async () => {
    const ref = (await store.createPayment(newPayment({ reference: "pay_guard_1" }))).reference;
    await expect(as(db, svc, "update payments set payment_status = 'confirmed' where reference = $1", [ref])).rejects.toThrow(/invalid payment transition|confirmed_requires/);
    await expect(as(db, svc, "update payments set payment_status = 'confirming' where reference = $1", [ref])).rejects.toThrow(/invalid payment transition/);
  });

  it("never allows confirmed without a verified, finalized, signed result", async () => {
    const ref = await submitted();
    await expect(as(db, svc, "update payments set payment_status = 'confirmed' where reference = $1", [ref])).rejects.toThrow(/payments_confirmed_requires_verification/);
    await expect(
      as(db, svc, "update payments set payment_status = 'confirmed', verification_status = 'verified' where reference = $1", [ref]),
    ).rejects.toThrow(/payments_confirmed_requires_verification/);
    await expect(
      as(db, svc, "update payments set payment_status = 'confirmed', verification_status = 'verified', finalized_at = now() where reference = $1", [ref]),
    ).rejects.toThrow(/payments_confirmed_requires_verification/);
  });

  it("keeps order fields and the signature immutable", async () => {
    const ref = await submitted();
    await expect(as(db, svc, "update payments set recipient_wallet_address = 'x' where reference = $1", [ref])).rejects.toThrow(/immutable/);
    await expect(as(db, svc, "update payments set output_mint = 'x' where reference = $1", [ref])).rejects.toThrow(/immutable/);
    await expect(as(db, svc, "update payments set transaction_signature = 'other' where reference = $1", [ref])).rejects.toThrow(/immutable/);
  });

  it("does not let a verified result be reverted", async () => {
    const ref = await submitted();
    await store.settle(ref, 5n);
    await expect(as(db, svc, "update payments set verification_status = 'unverified' where reference = $1", [ref])).rejects.toThrow(/cannot be reverted|invalid payment transition/);
  });
});

describe("record_submission and signature uniqueness", () => {
  it("only one caller wins the awaiting_signature -> submitted transition", async () => {
    const ref = (await store.createPayment(newPayment({ reference: "pay_cas_1" }))).reference;
    const results = await Promise.all([1, 2, 3].map(() => store.recordSubmission(ref, sigOf(77))));
    expect(results.filter((r) => r?.applied)).toHaveLength(1);
    const p = await store.get(ref);
    expect(p?.payment_status).toBe("submitted");
    expect(p?.order_transaction).toBeNull();
  });

  it("binds a signature to at most one payment", async () => {
    await store.createPayment(newPayment({ reference: "pay_sig_a" }));
    await store.createPayment(newPayment({ reference: "pay_sig_b" }));
    await store.recordSubmission("pay_sig_a", sigOf(55));
    await expect(store.recordSubmission("pay_sig_b", sigOf(55))).rejects.toMatchObject({ code: "unique_violation" });
    expect((await store.get("pay_sig_b"))?.payment_status).toBe("awaiting_signature");
  });

  it("allows a late signature once, and never replaces it", async () => {
    await store.createPayment(newPayment({ reference: "pay_late_1" }));
    await store.recordSubmission("pay_late_1", null);
    expect((await store.attachSignature("pay_late_1", sigOf(66)))?.applied).toBe(true);
    expect((await store.attachSignature("pay_late_1", sigOf(67)))?.applied).toBe(false);
    expect((await store.get("pay_late_1"))?.transaction_signature).toBe(sigOf(66));
  });
});

describe("settle_payment", () => {
  it("marks a payment confirmed only through settlement and stores the verified amount", async () => {
    const ref = await submitted();
    const r = await store.settle(ref, 5_500_000n, { signature: "s" });
    expect(r?.outcome).toBe("settled");
    expect(r?.payment).toMatchObject({ payment_status: "confirmed", verification_status: "verified", output_usdc_value: "5500000" });
    expect(r?.payment.finalized_at).not.toBeNull();
    expect((await store.settle(ref, 5_500_000n))?.outcome).toBe("already_settled");
  });

  it("refuses to settle unsubmitted, unsigned or zero amount payments", async () => {
    const awaiting = (await store.createPayment(newPayment({ reference: "pay_set_nosub" }))).reference;
    expect((await store.settle(awaiting, 5n))?.outcome).toBe("not_settleable");
    await store.createPayment(newPayment({ reference: "pay_set_nosig" }));
    await store.recordSubmission("pay_set_nosig", null);
    expect((await store.settle("pay_set_nosig", 5n))?.outcome).toBe("not_settleable");
    const ok = await submitted();
    await expect(store.settle(ok, 0n)).rejects.toBeInstanceOf(StoreError);
  });

  it("marks the invoice Paid at or above the minimum and records excess", async () => {
    const inv = await seedInvoice(db, "inv_paid", 1_000_000, 990_000);
    const ref = await submittedForInvoice(inv);
    const r = await store.settle(ref, 1_200_000n);
    expect(r).toMatchObject({ outcome: "settled", invoice_status: "paid" });
    const [row] = await as<{ status: string; consumed_by_payment_id: string }>(db, svc, "select status, consumed_by_payment_id from invoices where id = $1", [inv]);
    expect(row.status).toBe("paid");
    expect(row.consumed_by_payment_id).toBe(r?.payment.id);
    const [ev] = await as<{ metadata: { excess_usdc: string } }>(db, svc, "select metadata from payment_events where event_type = 'invoice_paid' and payment_id = $1", [r?.payment.id]);
    expect(ev.metadata.excess_usdc).toBe("200000");
  });

  it("marks the invoice Underpaid below the minimum and consumes it", async () => {
    const inv = await seedInvoice(db, "inv_under", 1_000_000, 990_000);
    const ref = await placedForInvoice(inv);
    const second = await placedForInvoice(inv);
    await forceSubmitted(ref);
    expect(await store.settle(ref, 989_999n)).toMatchObject({ outcome: "settled", invoice_status: "underpaid" });
    const [row] = await as<{ status: string }>(db, svc, "select status from invoices where id = $1", [inv]);
    expect(row.status).toBe("underpaid");
    // a second payment cannot settle the consumed invoice
    await forceSubmitted(second);
    expect((await store.settle(second, 1_000_000n))?.outcome).toBe("invoice_conflict");
  });

  it("lets exactly one of several concurrent payments settle an invoice; the rest need review", async () => {
    const inv = await seedInvoice(db, "inv_race", 1_000_000, 990_000);
    const refs: string[] = [];
    for (let i = 0; i < 4; i++) refs.push(await placedForInvoice(inv));
    for (const r of refs) await forceSubmitted(r);
    const results = await Promise.all(refs.map((r) => store.settle(r, 1_000_000n)));
    expect(results.filter((r) => r?.outcome === "settled")).toHaveLength(1);
    const conflicts = results.filter((r) => r?.outcome === "invoice_conflict");
    expect(conflicts).toHaveLength(3);
    for (const c of conflicts) {
      expect(c?.payment).toMatchObject({ payment_status: "requires_review", verification_status: "verified", failure_code: "invoice_unavailable" });
    }
    const [row] = await as<{ n: string }>(db, svc, "select count(*)::text as n from invoices where id = $1 and consumed_by_payment_id is not null", [inv]);
    expect(row.n).toBe("1");
  });

  it("does not settle onto a cancelled invoice", async () => {
    const inv = await seedInvoice(db, "inv_cancelled");
    const ref = await submittedForInvoice(inv);
    // Legacy or corrupted state: the transition guard would refuse this, so it is bypassed to prove settlement still refuses.
    await db.exec("alter table invoices disable trigger invoices_transition_guard");
    await as(db, svc, "update invoices set status = 'cancelled' where id = $1", [inv]);
    await db.exec("alter table invoices enable trigger invoices_transition_guard");
    expect((await store.settle(ref, 1_000_000n))?.outcome).toBe("invoice_conflict");
  });

  it("blocks Paid/Underpaid without a confirmed payment and makes settled invoices final", async () => {
    const inv = await seedInvoice(db, "inv_guard");
    const ref = await submittedForInvoice(inv);
    const p = await store.get(ref);
    await expect(as(db, svc, "update invoices set status = 'paid', consumed_by_payment_id = $2 where id = $1", [inv, p?.id])).rejects.toThrow(/requires a verified payment/);
    const done = await seedInvoice(db, "inv_final");
    await store.settle(await submittedForInvoice(done), 1_000_000n);
    await expect(as(db, svc, "update invoices set status = 'open' where id = $1", [done])).rejects.toThrow(/final/);
  });
});

describe("transition_payment", () => {
  it("is a compare and set that reports when the state was not as expected", async () => {
    const ref = await submitted();
    const a = await store.transition(ref, ["submitted"], "confirming", "awaiting_finality");
    expect(a?.applied).toBe(true);
    const b = await store.transition(ref, ["submitted"], "failed", "x", { failureCode: "x" });
    expect(b?.applied).toBe(false);
    expect(b?.payment.payment_status).toBe("confirming");
    expect(await store.transition("nope", ["submitted"], "failed", "x")).toBeNull();
  });
});

describe("idempotency records", () => {
  it("claims once, detects replays, and can release an unfinished claim", async () => {
    const first = await store.claimIdempotency("scope", "key-1", "hash-a");
    expect(first.created).toBe(true);
    const replay = await store.claimIdempotency("scope", "key-1", "hash-a");
    expect(replay).toMatchObject({ created: false, requestHash: "hash-a", responseReference: null });
    await store.completeIdempotency("scope", "key-1", "pay_x");
    expect(await store.claimIdempotency("scope", "key-1", "hash-b")).toMatchObject({ created: false, requestHash: "hash-a", responseReference: "pay_x" });
    await store.releaseIdempotency("scope", "key-1");
    expect((await store.claimIdempotency("scope", "key-1", "hash-a")).created).toBe(false);
    await store.claimIdempotency("scope", "key-2", "h");
    await store.releaseIdempotency("scope", "key-2");
    expect((await store.claimIdempotency("scope", "key-2", "h")).created).toBe(true);
  });

  it("lets only one of many concurrent claimers create the record", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => store.claimIdempotency("scope", "key-race", "h")));
    expect(results.filter((r) => r.created)).toHaveLength(1);
  });
});

describe("list_reconcilable_payments", () => {
  it("lists idle in-flight payments and expired unsigned orders only", async () => {
    const stale = await submitted();
    await db.exec("alter table payments disable trigger payments_updated_at");
    await db.query("update payments set updated_at = now() - interval '5 minutes' where reference = $1", [stale]);
    await db.exec("alter table payments enable trigger payments_updated_at");
    await store.createPayment(newPayment({ reference: "pay_rec_expired", order_expires_at: new Date(Date.now() - 1000).toISOString() }));
    await store.createPayment(newPayment({ reference: "pay_rec_live" }));
    const fresh = await submitted();
    const refs = (await store.listReconcilable(30, 100)).map((r) => r.reference);
    expect(refs).toContain(stale);
    expect(refs).toContain("pay_rec_expired");
    expect(refs).not.toContain("pay_rec_live");
    expect(refs).not.toContain(fresh);
  });
});

describe("access", () => {
  it("payment functions cannot be called by clients", async () => {
    for (const actor of [{ role: "anon" }, { role: "authenticated", userId: IDS.payer }] as const) {
      await expect(as(db, actor, "select public.get_payment('pay_ref_1')")).rejects.toThrow(/permission denied/);
      await expect(as(db, actor, "select public.settle_payment('pay_ref_1', 1)")).rejects.toThrow(/permission denied/);
      await expect(as(db, actor, "select public.claim_idempotency('s','k','h')")).rejects.toThrow(/permission denied/);
    }
  });
});
