import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { INVOICE_STATUSES, invoiceTransitionAllowed } from "@/lib/invoices/types";
import { as, createDb } from "./db-harness";
import { IDS, newPayment, pgliteRpc, seedInvoice, seedUsers } from "./payments-harness";
import { InvoiceStore } from "@/lib/invoices/store";
import { addr, PAYER, RECIPIENT } from "../fixtures/solana";

const svc = { role: "service_role" } as const;
const MIGRATION = "20261229000000_remove_payment_requests.sql";
const sqlOf = (f: string) => readFileSync(path.resolve(__dirname, "../../supabase/migrations", f), "utf8");

describe("remove payment requests migration", () => {
  it("applies on top of data that references requests, keeps payments and drops the request objects", async () => {
    const db = await createDb(MIGRATION);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
    const req = await as<{ id: string }>(db, svc, "insert into payment_requests (reference, requester_user_id, amount_value, currency_code, amount_mode, expires_at) values ('req_old', $1, 5, 'USD', 'fiat', now() + interval '1 day') returning id", [IDS.recipient]);
    await as(
      db,
      svc,
      `insert into payments (reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address, payment_request_id,
         input_mint, input_token_program, output_mint, output_token_program, payment_status, verification_status)
       values ('pay_old_unpaid', $1, $2, $3, $4, $5, 'm', 'p', 'o', 'p', 'initiated', 'unverified')`,
      [IDS.payer, PAYER, IDS.recipient, RECIPIENT, req[0].id],
    );
    await as(
      db,
      svc,
      `insert into payments (reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address, payment_request_id,
         input_mint, input_token_program, output_mint, output_token_program, payment_status, verification_status,
         finalized_at, transaction_signature, output_usdc_value)
       values ('pay_old_req', $1, $2, $3, $4, $5, 'm', 'p', 'o', 'p', 'confirmed', 'verified', now(), 'sig_old_req', 5)`,
      [IDS.payer, PAYER, IDS.recipient, RECIPIENT, req[0].id],
    );
    await db.exec(sqlOf(MIGRATION));

    const q = async (sql: string) => (await db.query<{ n: string }>(sql)).rows[0].n;
    expect(await q("select count(*)::text n from information_schema.tables where table_schema = 'public' and table_name = 'payment_requests'")).toBe("0");
    expect(await q("select count(*)::text n from information_schema.columns where table_schema = 'public' and column_name = 'payment_request_id'")).toBe("0");
    expect(await q("select count(*)::text n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and (p.proname like '%payment_request%' or p.proname in ('request_json', 'snapshot_request_recipient'))")).toBe("0");
    expect(await q("select count(*)::text n from pg_indexes where schemaname = 'public' and indexdef ilike '%payment_request%'")).toBe("0");
    expect(await q("select count(*)::text n from pg_policies where tablename = 'payment_requests'")).toBe("0");
    expect(await q("select count(*)::text n from payments where reference = 'pay_old_unpaid'")).toBe("0");
    expect(await q("select count(*)::text n from payments where reference = 'pay_old_req'")).toBe("1");
    // Each of the redefined functions still works without the request branch.
    const store = new InvoiceStore(pgliteRpc(db));
    expect(await store.receipt("pay_old_req")).toMatchObject({ payment: { reference: "pay_old_req" }, invoice: null });
    expect(Object.keys((await store.receipt("pay_old_req")) ?? {})).not.toContain("payment_request");
    await db.close();
  });

  it("deletes only never-submitted attempts linked to a request, keeping confirmed, in-flight and signed payments", async () => {
    const db = await createDb(MIGRATION);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const req = await as<{ id: string }>(db, svc, "insert into payment_requests (reference, requester_user_id, amount_value, currency_code, amount_mode, expires_at) values ('req_x', $1, 5, 'USD', 'fiat', now() + interval '1 day') returning id", [IDS.recipient]);
    const ins = (ref: string, status: string, sig: boolean) =>
      as(db, svc, `insert into payments (reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address, payment_request_id,
         input_mint, input_token_program, output_mint, output_token_program, payment_status, verification_status, finalized_at, transaction_signature, output_usdc_value)
       values ($1, $2, $3, $4, $5, $6, 'm', 'p', 'o', 'p', $7, 'verified', now(), case when $8::boolean then 'sig_' || $1 end, 5)`, [ref, IDS.payer, PAYER, IDS.recipient, RECIPIENT, req[0].id, status, sig]);
    await ins("pay_unpaid", "awaiting_signature", false);
    await ins("pay_paid", "confirmed", true);
    // In-flight or signed rows are never deleted, whatever their status.
    await ins("pay_submitted", "submitted", true);
    await ins("pay_confirming", "confirming", true);
    await ins("pay_review", "requires_review", true);
    await ins("pay_failed_signed", "failed", true);
    await as(db, svc, "insert into payment_events (payment_id, event_type) select id, 'order_created' from payments where reference = 'pay_unpaid'");
    await as(db, svc, "insert into payment_events (payment_id, event_type) select id, 'order_created' from payments where reference = 'pay_submitted'");
    await db.exec(sqlOf(MIGRATION));
    const q = async (sql: string) => (await db.query<{ n: string }>(sql)).rows[0].n;
    expect(await q("select count(*)::text n from payments where reference = 'pay_unpaid'")).toBe("0");
    for (const r of ["pay_paid", "pay_submitted", "pay_confirming", "pay_review", "pay_failed_signed"]) {
      expect(await q(`select count(*)::text n from payments where reference = '${r}'`)).toBe("1");
    }
    expect(await q("select count(*)::text n from payment_events")).toBe("1");
    const trg = await q("select count(*)::text n from pg_trigger where tgname = 'payment_events_append_only' and tgenabled = 'O'");
    expect(trg).toBe("1");
    await db.close();
  });

  it("stops with a clear message and changes nothing when an invoice has more than one confirmed payment", async () => {
    const db = await createDb(MIGRATION);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const invoiceId = await seedInvoice(db, "inv_dup_1");
    await seedInvoice(db, "inv_ok_1");
    const ins = (ref: string) =>
      as(db, svc, `insert into payments (reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address, invoice_id,
         input_mint, input_token_program, output_mint, output_token_program, payment_status, verification_status, finalized_at, transaction_signature, output_usdc_value)
       values ($1, $2, $3, $4, $5, $6, 'm', 'p', 'o', 'p', 'confirmed', 'verified', now(), 'sig_' || $1, 5)`, [ref, IDS.payer, PAYER, IDS.recipient, RECIPIENT, invoiceId]);
    await ins("pay_dup_a");
    await ins("pay_dup_b");

    const snapshot = async () => ({
      payments: (await db.query("select reference, payment_status from payments order by reference")).rows,
      tables: (await db.query("select table_name from information_schema.tables where table_schema = 'public' order by 1")).rows,
      columns: (await db.query("select table_name, column_name from information_schema.columns where table_schema = 'public' order by 1, 2")).rows,
      indexes: (await db.query("select indexname from pg_indexes where schemaname = 'public' order by 1")).rows,
      funcs: (await db.query("select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::text)) as h from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'")).rows,
    });
    const before = await snapshot();
    await expect(db.exec(sqlOf(MIGRATION))).rejects.toThrow(/more than one confirmed payment: inv_dup_1\./);
    expect(await snapshot()).toEqual(before);
    // The payment records were neither deleted nor rewritten, and the request table is still there.
    expect(before.payments).toHaveLength(2);
    expect(before.tables).toContainEqual({ table_name: "payment_requests" });
    await db.close();
  });

  it("is safe to apply to a fresh database in order and leaves the shared payment engine working", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const created = await as<{ r: { rejected?: string; reference?: string } }>(db, svc, "select public.create_payment($1::jsonb) as r", [JSON.stringify(newPayment({ reference: "pay_after_drop", recipient_wallet_address: RECIPIENT }))]);
    expect(created[0].r.rejected).toBeUndefined();
    expect(created[0].r.reference).toBe("pay_after_drop");
    await db.close();
  });
});

describe("database invoice status guard", () => {
  let dbp: Promise<PGlite> | null = null;
  const getDb = () => (dbp ??= (async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    return db;
  })());
  const invoice = async (ref: string, status: string) => {
    const db = await getDb();
    await as(db, svc, "insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, status, expires_at) values ($1, $2, 'x', 1000, 'USD', 1000000, 995000, $3, now() + interval '1 day')", [ref, IDS.recipient, status]);
  };
  const setStatus = async (ref: string, status: string) => {
    const db = await getDb();
    await as(db, svc, "update invoices set status = $2 where reference = $1", [ref, status]);
  };

  it("invoice_transition_allowed matches the TypeScript map for every pair", async () => {
    const db = await getDb();
    for (const from of INVOICE_STATUSES) {
      for (const to of INVOICE_STATUSES) {
        const rows = await as<{ ok: boolean }>(db, svc, "select public.invoice_transition_allowed($1, $2) as ok", [from, to]);
        expect(rows[0].ok, `${from} -> ${to}`).toBe(invoiceTransitionAllowed(from, to));
      }
    }
  });

  it("rejects transitions outside the map", async () => {
    await invoice("inv_g_cancelled", "open");
    await setStatus("inv_g_cancelled", "cancelled");
    await expect(setStatus("inv_g_cancelled", "open")).rejects.toThrow(/invalid invoice transition/);
    await invoice("inv_g_draft", "draft");
    await expect(setStatus("inv_g_draft", "processing")).rejects.toThrow();
    await invoice("inv_g_open", "open");
    await expect(setStatus("inv_g_open", "draft")).rejects.toThrow();
    await setStatus("inv_g_open", "expired");
    await expect(setStatus("inv_g_open", "open")).rejects.toThrow(/invalid invoice transition/);
  });

  it("allows the normal lifecycle: draft to open to processing and back to open", async () => {
    await invoice("inv_g_life", "draft");
    await setStatus("inv_g_life", "open");
    await setStatus("inv_g_life", "processing");
    await setStatus("inv_g_life", "open");
    await setStatus("inv_g_life", "cancelled");
  });

  it("allows only one confirmed payment per invoice", async () => {
    const db = await getDb();
    const idx = await db.query<{ indexdef: string }>("select indexdef from pg_indexes where indexname = 'payments_one_confirmed_per_invoice'");
    expect(idx.rows[0].indexdef).toMatch(/UNIQUE/i);
    expect(idx.rows[0].indexdef).toMatch(/payment_status = 'confirmed'/);
  });

  it("the invoice recipient snapshot and merchant only creation are enforced by the database", async () => {
    const db = await getDb();
    await invoice("inv_g_snap", "open");
    await expect(as(db, svc, "update invoices set recipient_wallet_address = 'Other' where reference = 'inv_g_snap'")).rejects.toThrow(/cannot change/);
    await expect(invoice("inv_g_personal", "open").then(() => as(db, svc, "insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at) values ('inv_g_p2', $1, 'x', 1, 'USD', 1, 1, now())", [IDS.payer]))).rejects.toThrow(/merchant/);
  });
});
