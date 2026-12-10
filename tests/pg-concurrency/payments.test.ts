import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "pg";
import { createPgEnv, fn, pgUrlConfigured, race, type PgEnv, type Outcome } from "./harness";
import {
  count, createPayment, events, invoiceRow, paymentRow, randomSignature, seedAccount, seedAdmin, seedInvoice,
  submit, submittedInvoicePayment, toReview, type Account, type Row,
} from "./fixtures";

// Real PostgreSQL, real migrations, independent connections. Skipped unless PG_TEST_URL is set.
// See paydeck-spec/TESTING.md and scripts/pg-test.sh.
const ROUNDS = 12;

let env: PgEnv;
let merchant: Account;
let payer: Account;
let admin: string;

const out = (o: Outcome) => {
  if (!o.ok) throw new Error(`unexpected database error ${o.code}: ${o.message}`);
  return o.value as Row;
};
const okAll = (os: Outcome[]) => os.map(out);
const reasonEvidence = (sig: string) => ({ conclusive: true, commitment: "finalized", signature: sig, err: "InstructionError" });
const REASON = "Explorer shows the transaction failed and no USDC reached the recipient.";

async function version(ref: string): Promise<string> {
  const r = await env.pool.query("select updated_at::text as v from payments where reference = $1", [ref]);
  return r.rows[0].v;
}
const release = (ref: string, sig: string, v: string, who = admin) =>
  fn("admin_release_failed_invoice", {
    p_admin: who, p_reference: ref, p_signature: sig, p_expected_version: v, p_reason: REASON, p_evidence: reasonEvidence(sig),
  });
const settle = (ref: string, amount = "1000000") => fn("settle_payment", { p_reference: ref, p_actual_usdc: amount, p_meta: {} });

describe.skipIf(!pgUrlConfigured)("real PostgreSQL concurrency: payments and invoices", () => {
  beforeAll(async () => {
    env = await createPgEnv();
    merchant = await seedAccount(env.pool, "merchant");
    payer = await seedAccount(env.pool);
    admin = await seedAdmin(env.pool);
  });
  afterAll(async () => {
    await env?.close();
  });

  it("runs on a real multi connection server", async () => {
    const r = await env.pool.query("select version() as v, current_database() as d");
    expect(r.rows[0].v).toMatch(/PostgreSQL/);
    expect(r.rows[0].d).toContain("test");
  });

  describe("scenario 1: two workers settle the same invoice at the same time", () => {
    it("same payment settled by several workers: exactly one settlement", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const p = await submittedInvoicePayment(env.pool, payer, merchant, inv);
        const res = okAll(await race(env, [settle(p.reference), settle(p.reference), settle(p.reference)]));
        expect(res.filter((r) => r.outcome === "settled")).toHaveLength(1);
        expect(res.filter((r) => r.outcome === "already_settled")).toHaveLength(2);
        expect(await events(env.pool, p.id, "settled")).toBe(1);
        expect(await events(env.pool, p.id, "invoice_paid")).toBe(1);
        const invoice = await invoiceRow(env.pool, inv.reference);
        expect(invoice).toMatchObject({ status: "paid", consumed_by_payment_id: p.id });
        expect((await paymentRow(env.pool, p.reference)).payment_status).toBe("confirmed");
      }
    });

    it("two payments for one invoice both reach settlement: only one consumes the invoice", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const a = await createPayment(env.pool, payer, merchant, inv);
        const b = await createPayment(env.pool, payer, merchant, inv);
        await submit(env.pool, a.reference, randomSignature());
        // The one attempt rule stops a second submission. Force the second one into the same state as a
        // legacy or manually repaired row, to prove settlement alone still protects the invoice.
        await env.pool.query("update payments set payment_status = 'submitted', transaction_signature = $2 where reference = $1", [b.reference, randomSignature()]);
        const res = okAll(await race(env, [settle(a.reference), settle(b.reference)]));
        expect(res.map((r) => r.outcome).sort()).toEqual(["invoice_conflict", "settled"]);
        const invoice = await invoiceRow(env.pool, inv.reference);
        const confirmed = await count(env.pool, "select 1 from payments where invoice_id = $1 and payment_status = 'confirmed'", [inv.id]);
        expect(confirmed).toBe(1);
        expect(invoice.status).toBe("paid");
        const winner = [a, b].find((p) => p.id === invoice.consumed_by_payment_id)!;
        expect(res.find((r) => r.outcome === "settled")!.payment.reference).toBe(winner.reference);
        expect((await paymentRow(env.pool, winner.reference)).payment_status).toBe("confirmed");
        const loser = [a, b].find((p) => p.id !== invoice.consumed_by_payment_id)!;
        expect((await paymentRow(env.pool, loser.reference)).payment_status).toBe("requires_review");
        expect(await events(env.pool, loser.id, "invoice_conflict")).toBe(1);
      }
    });
  });

  describe("scenario 2: two workers process the same transaction signature", () => {
    it("the same signature on two payments is bound to exactly one", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const a = await createPayment(env.pool, payer, merchant);
        const b = await createPayment(env.pool, payer, merchant);
        const sig = randomSignature();
        const res = await race(env, [
          fn("record_submission", { p_reference: a.reference, p_signature: sig }),
          fn("record_submission", { p_reference: b.reference, p_signature: sig }),
        ]);
        expect(res.filter((r) => r.ok)).toHaveLength(1);
        const failed = res.find((r) => !r.ok)!;
        expect(failed.ok === false && failed.code).toBe("23505");
        const bound = await count(env.pool, "select 1 from payments where transaction_signature = $1", [sig]);
        expect(bound).toBe(1);
        const [pa, pb] = [await paymentRow(env.pool, a.reference), await paymentRow(env.pool, b.reference)];
        const winner = pa.transaction_signature === sig ? pa : pb;
        const loser = winner === pa ? pb : pa;
        expect(winner.payment_status).toBe("submitted");
        // The losing transaction rolled back completely: no signature, no state change, no event.
        expect(loser).toMatchObject({ payment_status: "awaiting_signature", transaction_signature: null });
        expect(await events(env.pool, loser.id, "submitted")).toBe(0);
        expect(await events(env.pool, winner.id, "submitted")).toBe(1);
      }
    });

    it("the same payment submitted twice with the same signature is recorded once", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const a = await createPayment(env.pool, payer, merchant);
        const sig = randomSignature();
        const res = okAll(await race(env, [
          fn("record_submission", { p_reference: a.reference, p_signature: sig }),
          fn("record_submission", { p_reference: a.reference, p_signature: sig }),
        ]));
        expect(res.filter((r) => r.applied === true)).toHaveLength(1);
        expect(res.filter((r) => r.applied === false)).toHaveLength(1);
        expect(await events(env.pool, a.id, "submitted")).toBe(1);
      }
    });

    it("the same signature settled through two reconcile workers stays one settlement", async () => {
      const p = await createPayment(env.pool, payer, merchant);
      await submit(env.pool, p.reference, randomSignature());
      const res = okAll(await race(env, [settle(p.reference), settle(p.reference)]));
      expect(res.map((r) => r.outcome).sort()).toEqual(["already_settled", "settled"]);
      expect(await events(env.pool, p.id, "settled")).toBe(1);
    });
  });

  describe("scenario 3: payment submission overlaps background reconciliation", () => {
    it("submission, reconcile claim and settlement on one payment end in one consistent state", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const p = await createPayment(env.pool, payer, merchant, inv);
        const sig = randomSignature();
        const res = okAll(await race(env, [
          fn("record_submission", { p_reference: p.reference, p_signature: sig }),
          fn("claim_payment_reconcile", { p_reference: p.reference }),
          settle(p.reference),
        ]));
        const row = await paymentRow(env.pool, p.reference);
        const invoice = await invoiceRow(env.pool, inv.reference);
        expect(res[0].applied).toBe(true);
        expect(await events(env.pool, p.id, "submitted")).toBe(1);
        expect(row.transaction_signature).toBe(sig);
        if (res[2].outcome === "settled") {
          expect(row.payment_status).toBe("confirmed");
          expect(invoice).toMatchObject({ status: "paid", consumed_by_payment_id: p.id });
          expect(await events(env.pool, p.id, "settled")).toBe(1);
        } else {
          // The settlement ran before the submission committed, so it correctly refused to settle.
          expect(res[2].outcome).toBe("not_settleable");
          expect(row.payment_status).toBe("submitted");
          expect(invoice.status).toBe("processing");
          expect(await events(env.pool, p.id, "settled")).toBe(0);
        }
        // A claim can only be granted once the payment is submitted, and then only for one worker.
        expect([true, false]).toContain(res[1].claimed);
        if (res[1].claimed) expect(row.reconcile_attempts).toBeGreaterThanOrEqual(1);
        else expect(row.reconcile_attempts).toBe(0);
      }
    });

    it("submission racing the unsigned-order expiry: exactly one wins and the invoice follows it", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const p = await createPayment(env.pool, payer, merchant, inv);
        const res = okAll(await race(env, [
          fn("record_submission", { p_reference: p.reference, p_signature: randomSignature() }),
          fn("transition_payment", { p_reference: p.reference, p_from: ["awaiting_signature"], p_to: "expired", p_event: "expired_unsigned" }),
        ]));
        expect([res[0].applied, res[1].applied].filter(Boolean)).toHaveLength(1);
        const row = await paymentRow(env.pool, p.reference);
        const invoice = await invoiceRow(env.pool, inv.reference);
        if (res[0].applied) {
          expect(row.payment_status).toBe("submitted");
          expect(invoice.status).toBe("processing");
        } else {
          expect(row.payment_status).toBe("expired");
          expect(row.transaction_signature).toBeNull();
          expect(invoice.status).toBe("open");
        }
      }
    });
  });

  describe("scenario 4: two workers update the same invoice state", () => {
    it("two cancellations: one cancels, the other is told it is not cancellable", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const res = okAll(await race(env, [
          fn("cancel_invoice", { p_reference: inv.reference, p_merchant: merchant.id }),
          fn("cancel_invoice", { p_reference: inv.reference, p_merchant: merchant.id }),
        ]));
        expect(res.map((r) => r.outcome).sort()).toEqual(["cancelled", "not_cancellable"]);
        expect((await invoiceRow(env.pool, inv.reference)).status).toBe("cancelled");
      }
    });

    it("cancellation versus submission: never a cancelled invoice with a submitted payment", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const p = await createPayment(env.pool, payer, merchant, inv);
        const res = okAll(await race(env, [
          fn("cancel_invoice", { p_reference: inv.reference, p_merchant: merchant.id }),
          fn("record_submission", { p_reference: p.reference, p_signature: randomSignature() }),
        ]));
        const invoice = await invoiceRow(env.pool, inv.reference);
        const row = await paymentRow(env.pool, p.reference);
        if (res[0].outcome === "cancelled") {
          expect(invoice.status).toBe("cancelled");
          expect(res[1]).toMatchObject({ applied: false, blocked: "invoice_unavailable" });
          expect(row.payment_status).toBe("awaiting_signature");
        } else {
          expect(res[0].outcome).toBe("in_flight");
          expect(invoice.status).toBe("processing");
          expect(row.payment_status).toBe("submitted");
        }
      }
    });

    it("two submissions for one invoice: the first wins, the other is refused", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const inv = await seedInvoice(env.pool, merchant);
        const a = await createPayment(env.pool, payer, merchant, inv);
        const b = await createPayment(env.pool, payer, merchant, inv);
        const res = okAll(await race(env, [
          fn("record_submission", { p_reference: a.reference, p_signature: randomSignature() }),
          fn("record_submission", { p_reference: b.reference, p_signature: randomSignature() }),
        ]));
        expect(res.filter((r) => r.applied === true)).toHaveLength(1);
        expect(res.filter((r) => r.blocked === "invoice_unavailable")).toHaveLength(1);
        expect(await count(env.pool, "select 1 from payments where invoice_id = $1 and payment_status = 'submitted'", [inv.id])).toBe(1);
        expect((await invoiceRow(env.pool, inv.reference)).status).toBe("processing");
      }
    });

    it("two identical state transitions on one payment: applied once, one audit event", async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const p = await createPayment(env.pool, payer, merchant);
        await submit(env.pool, p.reference, randomSignature());
        const t = () => fn("transition_payment", { p_reference: p.reference, p_from: ["submitted"], p_to: "confirming", p_event: "to_confirming" });
        const res = okAll(await race(env, [t(), t(), t()]));
        expect(res.filter((r) => r.applied)).toHaveLength(1);
        expect(await events(env.pool, p.id, "to_confirming")).toBe(1);
      }
    });
  });

  describe("scenario 5: an admin releases an invoice while reconciliation runs", () => {
    async function heldInvoice() {
      const inv = await seedInvoice(env.pool, merchant);
      const p = await submittedInvoicePayment(env.pool, payer, merchant, inv);
      await toReview(env.pool, p.reference);
      return { inv, p };
    }

    it("release versus settlement: exactly one wins, never both", async () => {
      const wins = { released: 0, settled: 0 };
      for (let i = 0; i < ROUNDS * 2; i++) {
        const { inv, p } = await heldInvoice();
        const v = await version(p.reference);
        const [rel, set] = okAll(await race(env, [release(p.reference, p.signature, v), settle(p.reference)]));
        const row = await paymentRow(env.pool, p.reference);
        const invoice = await invoiceRow(env.pool, inv.reference);
        const decisions = await count(env.pool, "select 1 from payment_review_decisions where payment_id = $1", [p.id]);
        if (rel.outcome === "released") {
          wins.released++;
          expect(set.outcome).toBe("not_settleable");
          expect(row.payment_status).toBe("failed");
          expect(invoice).toMatchObject({ status: "open", consumed_by_payment_id: null });
          expect(await events(env.pool, p.id, "settled")).toBe(0);
          expect(await events(env.pool, p.id, "admin_failed_invoice_released")).toBe(1);
          expect(decisions).toBe(1);
        } else {
          wins.settled++;
          expect(set.outcome).toBe("settled");
          expect(rel.outcome).toBe("rejected");
          expect(row.payment_status).toBe("confirmed");
          expect(invoice).toMatchObject({ status: "paid", consumed_by_payment_id: p.id });
          expect(await events(env.pool, p.id, "admin_failed_invoice_released")).toBe(0);
          // The rejected attempt is still recorded.
          expect(await events(env.pool, p.id, "admin_failed_invoice_release_rejected")).toBe(1);
          expect(decisions).toBe(0);
        }
      }
      expect(wins.released + wins.settled).toBe(ROUNDS * 2);
    });

    it("two admins release the same payment: one release, one decision, no double release", async () => {
      const admin2 = await seedAdmin(env.pool);
      for (let i = 0; i < ROUNDS; i++) {
        const { inv, p } = await heldInvoice();
        const v = await version(p.reference);
        const res = okAll(await race(env, [release(p.reference, p.signature, v, admin), release(p.reference, p.signature, v, admin2)]));
        expect(res.map((r) => r.outcome).sort()).toEqual(["already_released", "released"]);
        expect(await events(env.pool, p.id, "admin_failed_invoice_released")).toBe(1);
        expect(await count(env.pool, "select 1 from payment_review_decisions where payment_id = $1", [p.id])).toBe(1);
        expect((await invoiceRow(env.pool, inv.reference)).status).toBe("open");
      }
    });

    it("release versus a second order being signed on the same invoice: no deadlock, no release", async () => {
      // Order B is created while the invoice is open and stays unsigned. Order A is submitted and reviewed.
      // The release locks A and the invoice, then looks at B. The submission of B locks B, then the invoice.
      // The two interleave in the opposite lock order, so this is forced deterministically here.
      const inv = await seedInvoice(env.pool, merchant);
      const a = await createPayment(env.pool, payer, merchant, inv);
      const b = await createPayment(env.pool, payer, merchant, inv);
      const sigA = randomSignature();
      await submit(env.pool, a.reference, sigA);
      await toReview(env.pool, a.reference);
      const v = await version(a.reference);

      const c2 = await env.pool.connect();
      const c1 = await env.pool.connect();
      try {
        await c2.query("begin");
        await c2.query("select 1 from payments where reference = $1 for update", [b.reference]);
        const pid = (await c1.query("select pg_backend_pid() as p")).rows[0].p;
        const rel = (async (): Promise<Outcome> => {
          try {
            await c1.query("begin");
            const value = await release(a.reference, sigA, v)(c1 as unknown as Client);
            await c1.query("commit");
            return { ok: true, value };
          } catch (e) {
            await c1.query("rollback").catch(() => undefined);
            return { ok: false, code: (e as { code?: string }).code, message: (e as Error).message };
          }
        })();
        // Wait until the release is blocked on a lock (it needs B) or has finished (it does not).
        let done = false;
        void rel.then(() => (done = true));
        for (let i = 0; i < 100 && !done; i++) {
          const w = await env.pool.query("select wait_event_type from pg_stat_activity where pid = $1", [pid]);
          if (w.rows[0]?.wait_event_type === "Lock") break;
          await new Promise((r) => setTimeout(r, 20));
        }
        let sub: Outcome;
        try {
          const value = await fn("record_submission", { p_reference: b.reference, p_signature: randomSignature() })(c2 as unknown as Client);
          await c2.query("commit");
          sub = { ok: true, value };
        } catch (e) {
          await c2.query("rollback").catch(() => undefined);
          sub = { ok: false, code: (e as { code?: string }).code, message: (e as Error).message };
        }
        const relOut = await rel;
        expect(relOut.ok === false ? `${relOut.code}: ${relOut.message}` : "ok").toBe("ok");
        expect(sub.ok === false ? `${sub.code}: ${sub.message}` : "ok").toBe("ok");
        // B was in flight when the release looked, so the release is refused and the invoice stays held.
        expect((relOut as { value: Row }).value).toMatchObject({ outcome: "rejected", reason: "other_attempt_in_flight" });
        expect((await invoiceRow(env.pool, inv.reference)).status).toBe("processing");
        expect(await events(env.pool, a.id, "admin_failed_invoice_release_rejected")).toBe(1);
        expect((sub as { value: Row }).value).toMatchObject({ applied: false, blocked: "invoice_unavailable" });
      } finally {
        c1.release();
        c2.release();
      }
    });
  });

  it("leaves no orphaned or inconsistent rows after all scenarios", async () => {
    // Every confirmed payment has a signature and a verified result. Every paid invoice has its payment.
    expect(await count(env.pool, "select 1 from payments where payment_status = 'confirmed' and (transaction_signature is null or verification_status <> 'verified')")).toBe(0);
    expect(await count(env.pool, "select 1 from invoices i where i.status in ('paid','underpaid') and not exists (select 1 from payments p where p.id = i.consumed_by_payment_id and p.payment_status = 'confirmed')")).toBe(0);
    expect(await count(env.pool, "select 1 from invoices i where (select count(*) from payments p where p.invoice_id = i.id and p.payment_status = 'confirmed') > 1")).toBe(0);
  });
});
