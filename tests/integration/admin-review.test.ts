import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { MarketService } from "@/lib/market/service";
import { AdminReviewStore, decideReview, decisionSchema, releaseFailedInvoice } from "@/lib/admin/review";
import { createOrder, executePayment, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { addr, finalizedTx, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb, expectDenied } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedInvoice, seedUsers } from "./payments-harness";

vi.mock("server-only", () => ({}));

const ADMIN = "00000000-0000-4000-8000-0000000000d1";
const DISABLED = "00000000-0000-4000-8000-0000000000d2";
const svc = { role: "service_role" } as const;
const EXPLAIN = "Checked the explorer and the settlement wallet history.";
const EVIDENCE = ["https://explorer.solana.com/tx/example"];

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
  await db.query("insert into auth.users (id, email) values ($1, 'admin@example.test'), ($2, 'old@example.test')", [ADMIN, DISABLED]);
  await db.query("insert into admin_users (user_id) values ($1)", [ADMIN]);
  await db.query("insert into admin_users (user_id, disabled_at) values ($1, now())", [DISABLED]);
});

function fresh() {
  n += 1;
  walletSig = new Uint8Array(64).fill(150 + (n % 90));
  walletSig[1] = n;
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

/** A payment that Jupiter reported as successful but whose chain data does not match: Requires Review. */
async function inReview(): Promise<string> {
  fresh();
  rpc.finalize(SIG, await finalizedTx({ signature: SIG, recipient: addr(99), usdcAfter: "5991920" }));
  const o = await createOrder(deps, {
    payer: { userId: IDS.payer, wallet: PAYER },
    recipient: { userId: IDS.recipient, wallet: RECIPIENT },
    inputMint: WSOL,
    inputAmountBaseUnits: 100_000_000n,
    idempotencyKey: `admin-key-${n}-abcdefgh`,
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
    idempotencyKey: `admin-exec-${n}-abcdefgh`,
  });
  if (!r.ok) throw new Error(JSON.stringify(r));
  expect((await store.get(o.payment.reference))!.payment_status).toBe("requires_review");
  return o.payment.reference;
}

const input = (action: "verified_successful" | "verified_failed" | "unresolved" | "potentially_suspicious") => ({ action, explanation: EXPLAIN, evidenceRefs: EVIDENCE });
const decisions = (ref: string) => as<Record<string, unknown>>(db, svc, "select * from payment_review_decisions where payment_reference = $1 order by created_at", [ref]);
const status = async (ref: string) => (await store.get(ref))!.payment_status;

describe("admin authorization", () => {
  it("only an enabled admin_users row is an admin, regardless of account type", async () => {
    expect(await admin.isAdmin(ADMIN)).toBe(true);
    expect(await admin.isAdmin(DISABLED)).toBe(false);
    expect(await admin.isAdmin(IDS.recipient)).toBe(false); // merchant
    expect(await admin.isAdmin(IDS.payer)).toBe(false);
  });

  it("admin functions reject a non admin even with the service role", async () => {
    const ref = await inReview();
    await expect(admin.queue(IDS.recipient)).rejects.toThrow();
    await expect(admin.detail(IDS.recipient, ref)).rejects.toThrow();
    await expect(admin.reopen(IDS.recipient, ref)).rejects.toThrow();
    await expect(admin.fail(DISABLED, ref)).rejects.toThrow();
    await expect(admin.record(IDS.recipient, ref, { action: "unresolved", resulting: "requires_review", reason: null, explanation: EXPLAIN, evidenceRefs: EVIDENCE, detail: {} })).rejects.toThrow();
    expect(await status(ref)).toBe("requires_review");
    expect(await decisions(ref)).toHaveLength(0);
  });

  it("blocks authenticated merchants and anonymous callers at RLS and function grants", async () => {
    const merchant = { role: "authenticated", userId: IDS.recipient } as const;
    for (const actor of [merchant, { role: "anon" } as const]) {
      await expectDenied(as(db, actor, "select * from admin_users"));
      await expectDenied(as(db, actor, "select * from payment_review_decisions"));
      await expectDenied(as(db, actor, "insert into admin_users (user_id) values ($1)", [actor.role === "anon" ? IDS.payer : IDS.recipient]));
      await expectDenied(as(db, actor, "select public.admin_review_queue($1, 10)", [IDS.recipient]));
      await expectDenied(as(db, actor, "select public.is_payment_admin($1)", [ADMIN]));
    }
  });

  it("the admin has no implicit read of the tables as an authenticated API user either", async () => {
    await expectDenied(as(db, { role: "authenticated", userId: ADMIN }, "select * from payment_review_decisions"));
  });
});

describe("queue and detail", () => {
  it("lists review payments with the required fields and no order transaction", async () => {
    const ref = await inReview();
    const items = await admin.queue(ADMIN, 200);
    const item = items.find((i) => i.reference === ref)!;
    expect(item).toMatchObject({
      signature: SIG,
      sender: PAYER,
      recipient: RECIPIENT,
      payment_type: "username",
      review_reason: expect.stringMatching(/^verification_/),
      latest_decision: null,
    });
    expect(Object.keys(item)).toEqual(
      expect.arrayContaining(["expected_usdc_base_units", "detected_usdc_base_units", "input_mint", "settlement_mint", "verification_status", "last_attempt_at", "last_attempt_outcome"]),
    );
    expect(JSON.stringify(item)).not.toContain("order_transaction");
    expect(items.every((i) => i.reference !== "" && i.review_reason !== undefined)).toBe(true);
  });

  it("detail includes attempts, events, Jupiter info and decisions, and no secrets", async () => {
    const ref = await inReview();
    const d = (await admin.detail(ADMIN, ref))!;
    expect(d.payment).toMatchObject({ reference: ref, status: "requires_review", jupiter_router: expect.any(String), signature: SIG });
    expect(d.attempts.length).toBeGreaterThanOrEqual(1);
    expect(d.events.length).toBeGreaterThan(1);
    expect(Object.keys(d.payment)).not.toContain("order_transaction");
    expect(Object.keys(d.payment)).not.toContain("quote");
    expect(await admin.detail(ADMIN, "pay_missing")).toBeNull();
  });
});

describe("decisions", () => {
  it("rejects missing explanation or evidence references", () => {
    expect(decisionSchema.safeParse({ action: "unresolved", explanation: "short", evidenceRefs: EVIDENCE }).success).toBe(false);
    expect(decisionSchema.safeParse({ action: "unresolved", explanation: EXPLAIN, evidenceRefs: [] }).success).toBe(false);
    expect(decisionSchema.safeParse({ action: "paid", explanation: EXPLAIN, evidenceRefs: EVIDENCE }).success).toBe(false);
    expect(decisionSchema.safeParse({ action: "unresolved", explanation: EXPLAIN, evidenceRefs: EVIDENCE, status: "confirmed" }).success).toBe(false);
  });

  it("Unresolved and Potentially suspicious append an audit row and keep Requires Review", async () => {
    const ref = await inReview();
    const a = await decideReview(admin, deps, ADMIN, ref, input("unresolved"));
    const b = await decideReview(admin, deps, ADMIN, ref, input("potentially_suspicious"));
    expect(a).toMatchObject({ ok: true, resulting: "requires_review" });
    expect(b).toMatchObject({ ok: true, resulting: "requires_review" });
    expect(await status(ref)).toBe("requires_review");
    const rows = await decisions(ref);
    expect(rows.map((r) => r.action)).toEqual(["unresolved", "potentially_suspicious"]);
    expect(rows[0]).toMatchObject({
      admin_user_id: ADMIN,
      previous_status: "requires_review",
      resulting_status: "requires_review",
      explanation: EXPLAIN,
      evidence_refs: EVIDENCE,
    });
    expect(String(rows[0].review_reason)).toMatch(/^verification_/);
    expect(rows[0].created_at).toBeTruthy();
    expect((await admin.queue(ADMIN)).find((i) => i.reference === ref)?.latest_decision).toBe("potentially_suspicious");
  });

  it("Verified successful re-runs shared verification and settles when the chain now proves the payment", async () => {
    const ref = await inReview();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_successful"));
    expect(r).toMatchObject({ ok: true, resulting: "confirmed", verification: "confirmed" });
    const p = (await store.get(ref))!;
    expect(p).toMatchObject({ payment_status: "confirmed", verification_status: "verified", output_usdc_value: "5991920" });
    const rows = await decisions(ref);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "verified_successful", previous_status: "requires_review", resulting_status: "confirmed" });
    const events = await as<{ event_type: string }>(db, svc, "select e.event_type from payment_events e join payments p on p.id = e.payment_id where p.reference = $1", [ref]);
    expect(events.map((e) => e.event_type)).toEqual(expect.arrayContaining(["admin_reverify", "settled"]));
  });

  it("Verified successful with insufficient evidence stays in Requires Review", async () => {
    const ref = await inReview(); // chain data still mismatches
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_successful"));
    expect(r).toMatchObject({ ok: true, resulting: "requires_review" });
    const p = (await store.get(ref))!;
    expect(p.payment_status).toBe("requires_review");
    expect(p.verification_status).not.toBe("verified");
    expect(p.output_usdc_value).toBeNull();
    expect((await decisions(ref))[0]).toMatchObject({ action: "verified_successful", resulting_status: "requires_review" });
  });

  it("Verified successful stays in Requires Review when the chain cannot be read right now", async () => {
    const ref = await inReview();
    rpc.down = true;
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_successful"));
    expect(r).toMatchObject({ ok: true, resulting: "requires_review", verification: "inconclusive" });
    const p = (await store.get(ref))!;
    expect(p).toMatchObject({ payment_status: "requires_review", reconcile_state: "review", next_retry_at: null });
    expect(p.failure_code).toMatch(/^verification_/);
  });

  it("Verified failed closes a permanently unverifiable payment as failed, without touching money", async () => {
    const ref = await inReview();
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_failed"));
    expect(r).toMatchObject({ ok: true, resulting: "failed" });
    expect(await store.get(ref)).toMatchObject({ payment_status: "failed", failure_code: "admin_verified_failed", verification_status: expect.not.stringMatching(/^verified$/) });
    expect((await decisions(ref))[0]).toMatchObject({ action: "verified_failed", previous_status: "requires_review", resulting_status: "failed" });
  });

  /** Links a review payment to an invoice that is held as processing, like a real in-flight invoice payment. */
  async function linkInvoice(ref: string) {
    const id = await seedInvoice(db, `inv_admin_${++n}`);
    await db.exec("alter table payments disable trigger payments_guard");
    await db.query("update payments set invoice_id = $2 where reference = $1", [ref, id]);
    await db.exec("alter table payments enable trigger payments_guard");
    await db.query("update invoices set status = 'processing' where id = $1", [id]);
    return id;
  }
  const invoiceStatus = async (id: string) => (await db.query<{ status: string }>("select status from invoices where id = $1", [id])).rows[0].status;

  it("Verified failed keeps the invoice held (not payable again) until a second explicit admin step", async () => {
    const ref = await inReview();
    const invoiceId = await linkInvoice(ref);
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_failed"));
    expect(r).toMatchObject({ ok: true, resulting: "failed" });
    expect(await invoiceStatus(invoiceId)).toBe("processing");
    expect((await decisions(ref))[0]).toMatchObject({ action: "verified_failed", resulting_status: "failed" });

    // Release needs a reason and conclusive failure evidence from the chain. An admin decision alone is not enough.
    const REASON = "Checked: no USDC reached the recipient wallet.";
    const sig = SIG;
    expect(await releaseFailedInvoice(admin, rpc, ADMIN, ref, { reason: "short" }).catch((e) => e)).toBeInstanceOf(Error);
    expect(await invoiceStatus(invoiceId)).toBe("processing");
    // The transaction did not fail on chain: nothing is released.
    expect(await releaseFailedInvoice(admin, rpc, ADMIN, ref, { reason: REASON })).toMatchObject({ ok: false });
    expect(await invoiceStatus(invoiceId)).toBe("processing");
    const err = { InstructionError: [1, { Custom: 6001 }] };
    rpc.txs.set(sig, await finalizedTx({ signature: sig, err }));
    rpc.statuses.set(sig, { confirmationStatus: "finalized", err });
    expect(await releaseFailedInvoice(admin, rpc, ADMIN, ref, { reason: REASON })).toMatchObject({ ok: true, outcome: "released", invoiceStatus: "open" });
    expect(await invoiceStatus(invoiceId)).toBe("open");
    expect(await releaseFailedInvoice(admin, rpc, ADMIN, ref, { reason: REASON })).toMatchObject({ ok: true, outcome: "already_released" });
    const ev = await db.query<{ event_type: string }>("select e.event_type from payment_events e join payments p on p.id = e.payment_id where p.reference = $1 and e.event_type = 'admin_failed_invoice_released'", [ref]);
    expect(ev.rows).toHaveLength(1);
  });

  it("the legacy release without chain proof no longer exists for any role", async () => {
    const ref = await inReview();
    const invoiceId = await linkInvoice(ref);
    await decideReview(admin, deps, ADMIN, ref, input("verified_failed"));
    const exists = await db.query("select 1 from pg_proc where proname = 'admin_release_held_invoice'");
    expect(exists.rows).toHaveLength(0);
    await expect(as(db, svc, "select public.admin_release_held_invoice($1, $2, 'Checked: no USDC reached the wallet.')", [ADMIN, ref])).rejects.toThrow();
    for (const role of ["anon", "authenticated"] as const) {
      await expect(as(db, { role, userId: ADMIN }, "select public.admin_release_held_invoice($1, $2, 'Checked: no USDC reached the wallet.')", [ADMIN, ref])).rejects.toThrow();
    }
    expect(await invoiceStatus(invoiceId)).toBe("processing");
  });

  it("releasing a held invoice needs an admin and conclusive chain evidence", async () => {
    const ref = await inReview();
    const invoiceId = await linkInvoice(ref);
    await decideReview(admin, deps, ADMIN, ref, input("verified_failed"));
    const sig = SIG;
    const err = { InstructionError: [1, { Custom: 6001 }] };
    rpc.txs.set(sig, await finalizedTx({ signature: sig, err }));
    rpc.statuses.set(sig, { confirmationStatus: "finalized", err });
    await expect(releaseFailedInvoice(admin, rpc, DISABLED, ref, { reason: "Checked: no USDC reached the recipient wallet." })).rejects.toThrow();
    expect(await invoiceStatus(invoiceId)).toBe("processing");
  });

  it("a payment failed by the system (not an admin) still releases its invoice", async () => {
    const ref = await inReview();
    const invoiceId = await linkInvoice(ref);
    await store.transition(ref, ["requires_review"], "failed", "not_landed", { failureCode: "not_landed" });
    expect(await invoiceStatus(invoiceId)).toBe("open");
  });

  it("Verified failed and its audit row are one transaction: a rejected audit row rolls back the failure", async () => {
    const ref = await inReview();
    await expect(
      admin.failAndRecord(ADMIN, ref, { reason: null, explanation: "short", evidenceRefs: EVIDENCE, detail: {} }),
    ).rejects.toThrow();
    expect(await status(ref)).toBe("requires_review");
    expect(await decisions(ref)).toHaveLength(0);
  });

  it("lists re-verifications that have no decision row after them", async () => {
    const ref = await inReview();
    await admin.reopen(ADMIN, ref);
    const list = await admin.unrecordedReverifications(ADMIN);
    expect(list.map((x) => x.reference)).toContain(ref);
    await admin.restore(ADMIN, ref, null);
    await admin.record(ADMIN, ref, { action: "unresolved", resulting: "requires_review", reason: null, explanation: EXPLAIN, evidenceRefs: EVIDENCE, detail: {} });
    expect((await admin.unrecordedReverifications(ADMIN)).map((x) => x.reference)).not.toContain(ref);
    await expect(admin.unrecordedReverifications(DISABLED)).rejects.toThrow();
  });

  it("Verified failed cannot fail a payment that verification proves was paid", async () => {
    const ref = await inReview();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_failed"));
    expect(r).toMatchObject({ ok: true, resulting: "confirmed" });
    expect(await status(ref)).toBe("confirmed");
  });

  it("Verified failed does not fail a payment while the chain cannot be read", async () => {
    const ref = await inReview();
    rpc.down = true;
    const r = await decideReview(admin, deps, ADMIN, ref, input("verified_failed"));
    expect(r).toMatchObject({ ok: true, resulting: "requires_review" });
    expect(await status(ref)).toBe("requires_review");
  });
});

describe("invalid transitions", () => {
  it("a payment that is not in Requires Review accepts no decision", async () => {
    const ref = await inReview();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    await decideReview(admin, deps, ADMIN, ref, input("verified_successful"));
    for (const a of ["verified_successful", "verified_failed", "unresolved", "potentially_suspicious"] as const) {
      expect(await decideReview(admin, deps, ADMIN, ref, input(a))).toMatchObject({ ok: false, status: 409, error: "not_in_review" });
    }
    expect(await status(ref)).toBe("confirmed");
    expect(await decisions(ref)).toHaveLength(1);
    expect(await decideReview(admin, deps, ADMIN, "pay_missing", input("unresolved"))).toMatchObject({ ok: false, status: 404 });
  });

  it("the database refuses to record a Paid result without verification, or a result that did not happen", async () => {
    const ref = await inReview();
    const base = { reason: null, explanation: EXPLAIN, evidenceRefs: EVIDENCE, detail: {} };
    expect(await admin.record(ADMIN, ref, { ...base, action: "verified_successful", resulting: "confirmed" })).toMatchObject({ recorded: false, reason: "state_mismatch" });
    expect(await admin.record(ADMIN, ref, { ...base, action: "unresolved", resulting: "failed" })).toMatchObject({ recorded: false, reason: "state_mismatch" });
    expect(await admin.record(ADMIN, ref, { ...base, action: "unresolved", resulting: "confirmed" })).toMatchObject({ recorded: false });
    expect(await decisions(ref)).toHaveLength(0);
  });

  it("no admin function can set confirmed on an unverified payment, and the table guards still apply", async () => {
    const ref = await inReview();
    await expectDenied(db.query("update payments set payment_status = 'confirmed' where reference = $1", [ref]));
    await expect(admin.reopen(ADMIN, ref)).resolves.toMatchObject({ reopened: true });
    await expect(admin.reopen(ADMIN, ref)).resolves.toMatchObject({ reopened: false, reason: "not_in_review" });
    await admin.restore(ADMIN, ref, null);
    expect(await status(ref)).toBe("requires_review");
  });

  it("the audit table constraints reject malformed rows", async () => {
    const ref = await inReview();
    const p = await store.get(ref);
    const ins = (action: string, explanation: string, refs: string) =>
      db.query(
        "insert into payment_review_decisions (payment_id, payment_reference, admin_user_id, action, previous_status, resulting_status, explanation, evidence_refs) values ($1,$2,$3,$4,'requires_review','requires_review',$5,$6::jsonb)",
        [p!.id, ref, ADMIN, action, explanation, refs],
      );
    await expectDenied(ins("mark_paid", EXPLAIN, '["x1x"]'));
    await expectDenied(ins("unresolved", "short", '["x1x"]'));
    await expectDenied(ins("unresolved", EXPLAIN, "[]"));
  });
});

describe("audit immutability", () => {
  it("decision rows cannot be updated, deleted or truncated, even by the service role", async () => {
    const ref = await inReview();
    await decideReview(admin, deps, ADMIN, ref, input("unresolved"));
    await expectDenied(db.query("update payment_review_decisions set explanation = 'rewritten history' where payment_reference = $1", [ref]));
    await expectDenied(db.query("delete from payment_review_decisions where payment_reference = $1", [ref]));
    await expectDenied(db.query("truncate payment_review_decisions"));
    await expectDenied(as(db, svc, "update payment_review_decisions set action = 'verified_successful' where payment_reference = $1", [ref]));
    await expectDenied(as(db, svc, "delete from payment_review_decisions where payment_reference = $1", [ref]));
    expect((await decisions(ref))[0].explanation).toBe(EXPLAIN);
  });
});
