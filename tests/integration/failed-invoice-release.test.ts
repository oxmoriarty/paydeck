import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { MarketService } from "@/lib/market/service";
import { AdminReviewStore, releaseFailedInvoice } from "@/lib/admin/review";
import { createOrder, executePayment, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { addr, finalizedTx, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedInvoice, seedUsers } from "./payments-harness";

vi.mock("server-only", () => ({}));

const ADMIN = "00000000-0000-4000-8000-0000000000e1";
const DISABLED = "00000000-0000-4000-8000-0000000000e2";
const REASON = "Explorer shows the transaction failed and no USDC reached the recipient.";
const FAILED = { InstructionError: [1, { Custom: 6001 }] };

let db: PGlite;
let store: PaymentStore;
let admin: AdminReviewStore;
let rpc: FakeRpc;
let deps: PaymentDeps;
let execute: ReturnType<typeof vi.fn>;
let n = 0;
let SIG = "";
let walletSig = new Uint8Array(64);

const market = () =>
  new MarketService({
    client: {
      tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL })], [token(WSOL)]),
      topSolanaPools: async () => poolsResponse([]),
      exchangeRates: async () => ({ data: { rates: {} } }) as never,
    },
    fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
  });

beforeAll(async () => {
  db = await createDb();
  const rpcFn = pgliteRpc(db);
  store = new PaymentStore(rpcFn);
  admin = new AdminReviewStore(rpcFn);
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
  await db.query("insert into auth.users (id, email) values ($1, 'admin-r@example.test'), ($2, 'old-r@example.test')", [ADMIN, DISABLED]);
  await db.query("insert into admin_users (user_id) values ($1)", [ADMIN]);
  await db.query("insert into admin_users (user_id, disabled_at) values ($1, now())", [DISABLED]);
});

function fresh() {
  n += 1;
  walletSig = new Uint8Array(64).fill(100 + (n % 100));
  walletSig[2] = n;
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  execute = vi.fn();
  deps = {
    store,
    rpc,
    jupiter: {
      getOrder: (async (p: { inputMint: string; amount: string; taker?: string }) => orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker })) as never,
      execute: execute as never,
    },
    market: market(),
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
  };
}

/** A payment in Requires Review (chain data did not match), the way the shared verification leaves it. */
async function inReview(): Promise<{ ref: string; sig: string }> {
  fresh();
  rpc.finalize(SIG, await finalizedTx({ signature: SIG, recipient: addr(99), usdcAfter: "5991920" }));
  const o = await createOrder(deps, {
    payer: { userId: IDS.payer, wallet: PAYER },
    recipient: { userId: IDS.recipient, wallet: RECIPIENT },
    inputMint: WSOL,
    inputAmountBaseUnits: 100_000_000n,
    idempotencyKey: `rel-key-${n}-abcdefgh`,
  });
  if (!o.ok) throw new Error(JSON.stringify(o));
  const bytes = Buffer.from(o.transaction as string, "base64");
  bytes.set(walletSig, 1);
  execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG, totalOutputAmount: "5000000" } });
  const r = await executePayment(deps, {
    userId: IDS.payer,
    reference: o.payment.reference,
    requestId: o.requestId as string,
    signedTransaction: bytes.toString("base64"),
    idempotencyKey: `rel-exec-${n}-abcdefgh`,
  });
  if (!r.ok) throw new Error(JSON.stringify(r));
  expect((await store.get(o.payment.reference))!.payment_status).toBe("requires_review");
  return { ref: o.payment.reference, sig: SIG };
}

const raw = async (sql: string, params: unknown[] = []) => {
  await db.exec("alter table payments disable trigger payments_guard");
  await db.exec("alter table invoices disable trigger invoices_settlement_guard");
  await db.exec("alter table invoices disable trigger invoices_transition_guard");
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("alter table payments enable trigger payments_guard");
    await db.exec("alter table invoices enable trigger invoices_settlement_guard");
    await db.exec("alter table invoices enable trigger invoices_transition_guard");
  }
};

/** Links the payment to an invoice held as processing. */
async function hold(ref: string, existing?: string) {
  const id = existing ?? (await seedInvoice(db, `inv_rel_${++n}`));
  await raw("update payments set invoice_id = $2 where reference = $1", [ref, id]);
  await raw("update invoices set status = 'processing' where id = $1", [id]);
  return id;
}

/** The chain says the transaction failed. */
function chainFailed(sig: string, err: unknown = FAILED) {
  return finalizedTx({ signature: sig, err }).then((tx) => {
    rpc.txs.set(sig, tx);
    rpc.statuses.set(sig, { confirmationStatus: "finalized", err });
  });
}

const invoiceRow = async (id: string) => (await db.query<{ status: string; expires_at: string; consumed_by_payment_id: string | null }>("select status, expires_at, consumed_by_payment_id from invoices where id = $1", [id])).rows[0];
const counts = async (ref: string) =>
  (
    await db.query<{ events: number; attempts: number; decisions: number }>(
      `select (select count(*)::int from payment_events e join payments p on p.id = e.payment_id where p.reference = $1 and e.event_type not like 'admin_failed_invoice%') as events,
              (select count(*)::int from payment_reconcile_attempts a join payments p on p.id = a.payment_id where p.reference = $1) as attempts,
              (select count(*)::int from payment_review_decisions where payment_reference = $1) as decisions`,
      [ref],
    )
  ).rows[0];
const eventCount = async (ref: string, type: string) =>
  (await db.query<{ c: number }>("select count(*)::int as c from payment_events e join payments p on p.id = e.payment_id where p.reference = $1 and e.event_type = $2", [ref, type])).rows[0].c;
const release = (ref: string, reason = REASON) => releaseFailedInvoice(admin, rpc, ADMIN, ref, { reason });
const payStatus = async (ref: string) => (await store.get(ref))!;

describe("verified failed invoice release", () => {
  it("releases a Requires Review payment proven failed on chain, keeps history and appends an audit row", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await chainFailed(sig);
    const before = await counts(ref);
    const exp = (await invoiceRow(inv)).expires_at;
    const r = await release(ref);
    expect(r).toEqual({ ok: true, outcome: "released", invoiceStatus: "open" });
    const p = await payStatus(ref);
    expect(p.payment_status).toBe("failed");
    expect(p.payment_status).not.toBe("confirmed");
    expect((await invoiceRow(inv)).status).toBe("open");
    expect((await invoiceRow(inv)).expires_at).toEqual(exp);
    expect((await invoiceRow(inv)).consumed_by_payment_id).toBeNull();
    const after = await counts(ref);
    expect(after.events).toBeGreaterThanOrEqual(before.events);
    expect(after.attempts).toBe(before.attempts);
    const d = await db.query<Record<string, unknown>>("select * from payment_review_decisions where payment_reference = $1 and action = 'invoice_released'", [ref]);
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0]).toMatchObject({ admin_user_id: ADMIN, previous_status: "requires_review", resulting_status: "failed", explanation: REASON });
    expect(await eventCount(ref, "admin_failed_invoice_released")).toBe(1);
  });

  it("releases a payment an admin closed as failed (held) and keeps its failure code", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await raw("update payments set payment_status = 'failed', failure_code = 'admin_verified_failed' where reference = $1", [ref]);
    await chainFailed(sig);
    expect(await release(ref)).toMatchObject({ ok: true, outcome: "released", invoiceStatus: "open" });
    expect((await payStatus(ref)).failure_code).toBe("admin_verified_failed");
    expect((await invoiceRow(inv)).status).toBe("open");
  });

  it("is idempotent: a duplicate release changes nothing and writes no second audit row", async () => {
    const { ref, sig } = await inReview();
    await hold(ref);
    await chainFailed(sig);
    expect(await release(ref)).toMatchObject({ ok: true, outcome: "released" });
    expect(await release(ref)).toMatchObject({ ok: true, outcome: "already_released" });
    expect(await eventCount(ref, "admin_failed_invoice_released")).toBe(1);
    expect((await db.query("select 1 from payment_review_decisions where payment_reference = $1 and action = 'invoice_released'", [ref])).rows).toHaveLength(1);
  });

  it("two admins releasing at once: exactly one releases, the other is a no-op", async () => {
    const { ref, sig } = await inReview();
    await hold(ref);
    await chainFailed(sig);
    const [a, b] = await Promise.all([release(ref), release(ref)]);
    expect([a, b].map((x) => (x.ok ? x.outcome : "error")).sort()).toEqual(["already_released", "released"]);
    expect(await eventCount(ref, "admin_failed_invoice_released")).toBe(1);
  });

  it("a released invoice past its expiry becomes expired and expiry is never extended", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await raw("update invoices set expires_at = now() - interval '1 hour' where id = $1", [inv]);
    const exp = (await invoiceRow(inv)).expires_at;
    await chainFailed(sig);
    expect(await release(ref)).toMatchObject({ ok: true, outcome: "released", invoiceStatus: "expired" });
    const row = await invoiceRow(inv);
    expect(row.status).toBe("expired");
    expect(row.expires_at).toEqual(exp);
  });

  it("rejects a payment without a signature and logs the rejection", async () => {
    const { ref } = await inReview();
    const inv = await hold(ref);
    await raw("update payments set transaction_signature = null where reference = $1", [ref]);
    expect(await release(ref)).toMatchObject({ ok: false, status: 409, error: "no_signature" });
    expect((await invoiceRow(inv)).status).toBe("processing");
    expect(await eventCount(ref, "admin_failed_invoice_release_rejected")).toBe(1);
  });

  describe("RPC results that do not prove failure change nothing", () => {
    const cases: [string, (sig: string) => Promise<void> | void, number, string][] = [
      ["RPC unavailable (timeout)", () => void (rpc.down = true), 503, "evidence_rpc_unavailable"],
      ["transaction not available at finalized (null, pending or unconfirmed)", (sig) => void rpc.statuses.set(sig, { confirmationStatus: "confirmed", err: null }) as never, 409, "evidence_not_finalized_or_unavailable"],
      ["transaction missing entirely", () => undefined, 409, "evidence_not_finalized_or_unavailable"],
      ["transaction without meta (ambiguous)", async (sig) => {
        const tx = await finalizedTx({ signature: sig });
        rpc.txs.set(sig, { ...tx, meta: null });
      }, 409, "evidence_ambiguous"],
      ["transaction succeeded (contradicting success evidence)", async (sig) => void rpc.finalize(sig, await finalizedTx({ signature: sig })), 409, "evidence_tx_succeeded"],
      ["status says success although the transaction shows an error", async (sig) => {
        await chainFailed(sig);
        rpc.statuses.set(sig, { confirmationStatus: "finalized", err: null });
      }, 409, "evidence_status_contradicts"],
      ["RPC returned a different transaction", async (sig) => {
        await chainFailed(sig);
        const tx = rpc.txs.get(sig)!;
        rpc.txs.set(sig, { ...tx, transaction: { ...tx.transaction, signatures: [bs58.encode(new Uint8Array(64).fill(7))] } });
      }, 409, "evidence_signature_mismatch"],
    ];
    for (const [name, setup, status, error] of cases) {
      it(name, async () => {
        const { ref, sig } = await inReview();
        const inv = await hold(ref);
        rpc.txs.delete(sig);
        rpc.statuses.delete(sig);
        await setup(sig);
        const r = await release(ref);
        expect(r).toMatchObject({ ok: false, status, error });
        expect((await invoiceRow(inv)).status).toBe("processing");
        expect((await payStatus(ref)).payment_status).toBe("requires_review");
        expect(await eventCount(ref, "admin_failed_invoice_released")).toBe(0);
        expect(await eventCount(ref, "admin_failed_invoice_release_rejected")).toBe(1);
      });
    }
  });

  it("rejects stale evidence: the payment changed after the chain lookup", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await chainFailed(sig);
    const d = await admin.detail(ADMIN, ref);
    const version = d!.payment.updated_at as string;
    await raw("update payments set last_error = 'changed' where reference = $1", [ref]);
    const r = await admin.releaseFailedInvoice(ADMIN, ref, { signature: sig, expectedVersion: version, reason: REASON, evidence: { conclusive: true, commitment: "finalized", signature: sig, err: "x" } });
    expect(r).toMatchObject({ outcome: "rejected", reason: "stale_evidence" });
    expect((await invoiceRow(inv)).status).toBe("processing");
  });

  it("the database refuses evidence that is not conclusive, even from a caller that skips the chain check", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    const d = await admin.detail(ADMIN, ref);
    const version = d!.payment.updated_at as string;
    for (const evidence of [{}, { conclusive: true }, { conclusive: true, commitment: "confirmed", signature: sig, err: "x" }, { conclusive: true, commitment: "finalized", signature: sig, err: "" }]) {
      const r = await admin.releaseFailedInvoice(ADMIN, ref, { signature: sig, expectedVersion: version, reason: REASON, evidence });
      expect(r.outcome).toBe("rejected");
    }
    const wrongSig = await admin.releaseFailedInvoice(ADMIN, ref, { signature: bs58.encode(new Uint8Array(64).fill(9)), expectedVersion: version, reason: REASON, evidence: { conclusive: true, commitment: "finalized", signature: sig, err: "x" } });
    expect(wrongSig).toMatchObject({ outcome: "rejected", reason: "signature_mismatch" });
    expect((await invoiceRow(inv)).status).toBe("processing");
  });

  it("rejects when stored evidence shows the payment may have succeeded", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await raw("update payments set settlement_evidence = '{\"x\":1}'::jsonb where reference = $1", [ref]);
    await chainFailed(sig);
    expect(await release(ref)).toMatchObject({ ok: false, error: "contradictory_success_evidence" });
    expect((await invoiceRow(inv)).status).toBe("processing");
  });

  it("rejects when another attempt for the invoice settled or is still in flight", async () => {
    const a = await inReview();
    const inv = await hold(a.ref);
    const b = await inReview();
    await hold(b.ref, inv);
    await chainFailed(a.sig);
    expect(await release(a.ref)).toMatchObject({ ok: false, error: "other_attempt_in_flight" });
    await raw("update payments set payment_status = 'confirmed', verification_status = 'verified', finalized_at = now(), output_usdc_value = 5000000 where reference = $1", [b.ref]);
    expect(await release(a.ref)).toMatchObject({ ok: false, error: "other_attempt_settled" });
    expect((await invoiceRow(inv)).status).toBe("processing");
    expect((await payStatus(a.ref)).payment_status).toBe("requires_review");
  });

  it("rejects a paid, underpaid or cancelled invoice and an invoice that is not held", async () => {
    for (const [status, error] of [["paid", "invoice_settled"], ["underpaid", "invoice_settled"], ["cancelled", "invoice_cancelled"], ["open", "invoice_not_held"]] as const) {
      const { ref, sig } = await inReview();
      const inv = await hold(ref);
      await chainFailed(sig);
      await raw("update invoices set status = $2 where id = $1", [inv, status]);
      expect(await release(ref)).toMatchObject({ ok: false, error });
      expect((await invoiceRow(inv)).status).toBe(status);
      expect((await payStatus(ref)).payment_status).toBe("requires_review");
    }
  });

  it("rejects a confirmed payment and a payment that is not an invoice payment", async () => {
    const c = await inReview();
    await hold(c.ref);
    await chainFailed(c.sig);
    await raw("update payments set payment_status = 'confirmed', verification_status = 'verified', finalized_at = now(), output_usdc_value = 5000000 where reference = $1", [c.ref]);
    expect(await release(c.ref)).toMatchObject({ ok: false, error: "payment_not_releasable" });
    const u = await inReview();
    await chainFailed(u.sig);
    expect(await release(u.ref)).toMatchObject({ ok: false, error: "not_an_invoice_payment" });
    expect(await release("pay_" + "z".repeat(24))).toMatchObject({ ok: false, status: 404 });
  });

  it("requires an admin and a reason", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await chainFailed(sig);
    const ev = { conclusive: true, commitment: "finalized", signature: sig, err: "x" };
    const d = await admin.detail(ADMIN, ref);
    const version = d!.payment.updated_at as string;
    await expect(releaseFailedInvoice(admin, rpc, DISABLED, ref, { reason: REASON })).rejects.toThrow();
    await expect(releaseFailedInvoice(admin, rpc, IDS.recipient, ref, { reason: REASON })).rejects.toThrow();
    await expect(admin.releaseFailedInvoice(ADMIN, ref, { signature: sig, expectedVersion: version, reason: "short", evidence: ev })).rejects.toThrow();
    await expect(admin.releaseFailedInvoice(ADMIN, ref, { signature: sig, expectedVersion: version, reason: "   ", evidence: ev })).rejects.toThrow();
    expect((await invoiceRow(inv)).status).toBe("processing");
  });

  it("never makes anything Paid: a released invoice cannot become paid without a verified payment, and the function never writes paid", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await chainFailed(sig);
    await release(ref);
    await expect(db.query("update invoices set status = 'paid' where id = $1", [inv])).rejects.toThrow();
    expect((await invoiceRow(inv)).status).toBe("open");
    const sql = readFileSync("supabase/migrations/20261222000000_final_hardening_failed_invoice_release.sql", "utf8").toLowerCase();
    expect(sql).not.toMatch(/status\s*=\s*'(paid|underpaid|confirmed)'\s*(,|where|\n)/);
    expect(sql).not.toMatch(/set\s+payment_status\s*=\s*'confirmed'/);
  });

  it("a later payment still needs its own verification: the release does not settle or consume the invoice", async () => {
    const { ref, sig } = await inReview();
    const inv = await hold(ref);
    await chainFailed(sig);
    await release(ref);
    const row = await invoiceRow(inv);
    expect(row.status).toBe("open");
    expect(row.consumed_by_payment_id).toBeNull();
    const p = await payStatus(ref);
    expect(p.verification_status).not.toBe("verified");
  });
});
