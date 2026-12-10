import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createDb, expectDenied } from "./db-harness";

const ALICE = "00000000-0000-4000-8000-00000000000a"; // personal
const MERCH = "00000000-0000-4000-8000-0000000000b1"; // merchant
const MERCH2 = "00000000-0000-4000-8000-0000000000b2"; // other merchant
const BOB = "00000000-0000-4000-8000-00000000000c"; // unrelated personal

const alice = { role: "authenticated", userId: ALICE } as const;
const merch = { role: "authenticated", userId: MERCH } as const;
const merch2 = { role: "authenticated", userId: MERCH2 } as const;
const bob = { role: "authenticated", userId: BOB } as const;
const guest = { role: "anon" } as const;
const service = { role: "service_role" } as const;

let db: PGlite;
let paymentId: string;
let invoiceId: string;

beforeAll(async () => {
  db = await createDb();
  for (const [id, name] of [
    [ALICE, "alice"],
    [MERCH, "shopone"],
    [MERCH2, "shoptwo"],
    [BOB, "bobby"],
  ]) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${name}@example.test`]);
  }
  const types: Record<string, string> = { [ALICE]: "personal", [MERCH]: "merchant", [MERCH2]: "merchant", [BOB]: "personal" };
  for (const [id, name] of [
    [ALICE, "alice"],
    [MERCH, "shopone"],
    [MERCH2, "shoptwo"],
    [BOB, "bobby"],
  ]) {
    await as(db, service, "insert into profiles (id, username, username_normalized, account_type) values ($1,$2,$2,$3)", [id, name, types[id]]);
  }
  await as(db, service, "insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [ALICE, "A".repeat(2) + "1".repeat(40)]);
  await as(db, service, "insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [MERCH, "B".repeat(2) + "2".repeat(40)]);
  await as(db, service, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop One')", [MERCH]);
  const inv = await as<{ id: string }>(
    db,
    service,
    `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code,
       settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at)
     values ('inv_ref_1', $1, 'Test invoice', 1000, 'USD', 1000000, 990000, now() + interval '1 day') returning id`,
    [MERCH],
  );
  invoiceId = inv[0].id;
  const pay = await as<{ id: string }>(
    db,
    service,
    `insert into payments (reference, payer_user_id, payer_wallet_address, recipient_user_id, recipient_wallet_address,
       invoice_id, input_mint, input_token_program, output_mint, output_token_program, payment_status, verification_status)
     values ('pay_ref_1', $1, 'payerwallet', $2, 'recipientwallet', $3, 'in', 'tp', 'out', 'tp', 'awaiting_signature', 'unverified') returning id`,
    [ALICE, MERCH, invoiceId],
  );
  paymentId = pay[0].id;
  await as(db, service, "insert into payment_events (payment_id, event_type, to_status) values ($1, 'created', 'awaiting_signature')", [paymentId]);
});

describe("RLS is enabled on every public table", () => {
  it("has row level security forced on for all tables", async () => {
    const rows = await as<{ relname: string; relrowsecurity: boolean }>(
      db,
      service,
      "select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'",
    );
    expect(rows.length).toBeGreaterThanOrEqual(13);
    for (const r of rows) expect(r.relrowsecurity, r.relname).toBe(true);
  });
});

describe("profiles", () => {
  it("lets an authenticated user read profiles but never an email column", async () => {
    const rows = await as<Record<string, unknown>>(db, bob, "select * from profiles");
    expect(rows).toHaveLength(4);
    expect(Object.keys(rows[0])).not.toContain("email");
  });
  it("denies guests", async () => {
    await expectDenied(as(db, guest, "select * from profiles"));
  });
  it("lets the owner update permitted fields only", async () => {
    const r = await as(db, alice, "update profiles set display_name = 'Alice' where id = $1 returning id", [ALICE]);
    expect(r).toHaveLength(1);
    await expectDenied(as(db, alice, "update profiles set account_type = 'merchant' where id = $1", [ALICE]));
    await expectDenied(as(db, alice, "update profiles set username = 'hacked', username_normalized = 'hacked' where id = $1", [ALICE]));
  });
  it("does not let another user update a profile", async () => {
    const r = await as(db, bob, "update profiles set display_name = 'pwn' where id = $1 returning id", [ALICE]);
    expect(r).toHaveLength(0);
  });
  it("does not let clients insert profiles", async () => {
    await expectDenied(as(db, bob, "insert into profiles (id, username, username_normalized, account_type) values (gen_random_uuid(), 'x', 'x', 'personal')"));
  });
  it("enforces username uniqueness after normalization and format", async () => {
    await db.query("insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000d1', 'd1@example.test')");
    await expectDenied(as(db, service, "insert into profiles (id, username, username_normalized, account_type) values ('00000000-0000-4000-8000-0000000000d1', 'Alice', 'alice', 'personal')"));
    await expectDenied(as(db, service, "insert into profiles (id, username, username_normalized, account_type) values ('00000000-0000-4000-8000-0000000000d1', 'a b', 'a b', 'personal')"));
  });
});

describe("wallets", () => {
  it("lets the owner read only their own wallet", async () => {
    expect(await as(db, alice, "select * from wallets")).toHaveLength(1);
    expect(await as(db, bob, "select * from wallets")).toHaveLength(0);
  });
  it("denies guests and client writes", async () => {
    await expectDenied(as(db, guest, "select * from wallets"));
    await expectDenied(as(db, alice, "update wallets set address = 'CCCC' where user_id = $1", [ALICE]));
    await expectDenied(as(db, bob, "insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [BOB, "D".repeat(2) + "3".repeat(40)]));
  });
  it("enforces one wallet per account and one account per wallet", async () => {
    await expectDenied(as(db, service, "insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [ALICE, "E".repeat(2) + "4".repeat(40)]));
    await expectDenied(as(db, service, "insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [BOB, "A".repeat(2) + "1".repeat(40)]));
  });
});

describe("merchant_profiles", () => {
  it("is visible only to its owner", async () => {
    expect(await as(db, merch, "select * from merchant_profiles")).toHaveLength(1);
    expect(await as(db, merch2, "select * from merchant_profiles")).toHaveLength(0);
    expect(await as(db, alice, "select * from merchant_profiles")).toHaveLength(0);
    await expectDenied(as(db, guest, "select * from merchant_profiles"));
  });
  it("cannot be created by a personal account", async () => {
    await expectDenied(as(db, alice, "insert into merchant_profiles (user_id, business_name) values ($1, 'Nope')", [ALICE]));
  });
  it("cannot be created for another user", async () => {
    await expectDenied(as(db, merch2, "insert into merchant_profiles (user_id, business_name) values ($1, 'Steal')", [MERCH]));
  });
  it("only the owner can update it", async () => {
    expect(await as(db, merch2, "update merchant_profiles set business_name = 'x' where user_id = $1 returning user_id", [MERCH])).toHaveLength(0);
    expect(await as(db, merch, "update merchant_profiles set business_name = 'Shop One Ltd' where user_id = $1 returning user_id", [MERCH])).toHaveLength(1);
  });
});

describe("invoices", () => {
  it("is visible only to the owning merchant", async () => {
    expect(await as(db, merch, "select * from invoices")).toHaveLength(1);
    expect(await as(db, merch2, "select * from invoices")).toHaveLength(0);
    expect(await as(db, alice, "select * from invoices")).toHaveLength(0);
    await expectDenied(as(db, guest, "select * from invoices"));
  });
  it("lets a merchant create an open invoice for themselves", async () => {
    const r = await as(
      db,
      merch,
      `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code,
         settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at)
       values ('inv_ref_2', $1, 'Second', 500, 'EUR', 500000, 495000, now() + interval '1 day') returning id`,
      [MERCH],
    );
    expect(r).toHaveLength(1);
  });
  it("blocks personal accounts and impersonation on insert", async () => {
    const sql = `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code,
         settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at)
       values ($2, $1, 'x', 500, 'EUR', 500000, 495000, now() + interval '1 day')`;
    await expectDenied(as(db, alice, sql, [ALICE, "inv_ref_3"]));
    await expectDenied(as(db, merch2, sql, [MERCH, "inv_ref_4"]));
  });
  it("prevents clients from changing status, amounts or settlement state", async () => {
    await expectDenied(as(db, merch, "update invoices set status = 'paid' where id = $1", [invoiceId]));
    await expectDenied(as(db, merch, "update invoices set settlement_target_usdc_base_units = 1 where id = $1", [invoiceId]));
    await expectDenied(as(db, merch, "update invoices set consumed_by_payment_id = $2 where id = $1", [invoiceId, paymentId]));
  });
  it("rejects unsupported currencies and a minimum above the target", async () => {
    await expectDenied(as(db, service, `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at) values ('inv_x', $1, 'x', 1, 'GBP', 1, 1, now())`, [MERCH]));
    await expectDenied(as(db, service, `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at) values ('inv_y', $1, 'x', 1, 'USD', 1, 2, now())`, [MERCH]));
  });
  it("lets only one payment consume an invoice", async () => {
    // Settlement is only reachable through a verified, confirmed payment (see payments-db.test.ts).
    await as(db, service, "update payments set transaction_signature = 'sig1', payment_status = 'submitted' where id = $1", [paymentId]);
    await as(db, service, "update payments set payment_status = 'confirmed', verification_status = 'verified', finalized_at = now(), output_usdc_value = 1000000 where id = $1", [paymentId]);
    await as(db, service, "update invoices set consumed_by_payment_id = $2, status = 'paid' where id = $1", [invoiceId, paymentId]);
    const second = await as<{ id: string }>(
      db,
      service,
      `insert into payments (reference, payer_wallet_address, recipient_wallet_address, invoice_id, input_mint, input_token_program,
         output_mint, output_token_program, payment_status, verification_status)
       values ('pay_ref_2', 'guestwallet', 'recipientwallet', $1, 'in', 'tp', 'out', 'tp', 'awaiting_signature', 'unverified') returning id`,
      [invoiceId],
    );
    const other = await as<{ id: string }>(
      db,
      service,
      `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at)
       values ('inv_z', $1, 'z', 1, 'USD', 1, 1, now() + interval '1 day') returning id`,
      [MERCH],
    );
    await expectDenied(as(db, service, "update invoices set consumed_by_payment_id = $2 where id = $1", [other[0].id, paymentId]));
    expect(second).toHaveLength(1);
  });
});

describe("payments and payment_events", () => {
  it("shows payments only to the payer and the recipient", async () => {
    expect(await as(db, alice, "select * from payments")).toHaveLength(1);
    expect(await as(db, merch, "select * from payments")).toHaveLength(1);
    expect(await as(db, bob, "select * from payments")).toHaveLength(0);
    expect(await as(db, merch2, "select * from payments")).toHaveLength(0);
    await expectDenied(as(db, guest, "select * from payments"));
  });
  it("denies every client write", async () => {
    await expectDenied(as(db, alice, "update payments set payment_status = 'paid' where id = $1", [paymentId]));
    await expectDenied(as(db, merch, "update payments set recipient_wallet_address = 'x' where id = $1", [paymentId]));
    await expectDenied(as(db, alice, "delete from payments where id = $1", [paymentId]));
    await expectDenied(as(db, alice, "insert into payments (reference, payer_wallet_address, recipient_wallet_address, input_mint, input_token_program, output_mint, output_token_program, payment_status, verification_status) values ('r','a','b','i','t','o','t','paid','verified')"));
  });
  it("scopes payment events to participants and keeps them append only", async () => {
    expect(await as(db, alice, "select * from payment_events")).toHaveLength(1);
    expect(await as(db, merch, "select * from payment_events")).toHaveLength(1);
    expect(await as(db, bob, "select * from payment_events")).toHaveLength(0);
    await expectDenied(as(db, guest, "select * from payment_events"));
    await expectDenied(as(db, service, "update payment_events set event_type = 'x'"));
    await expectDenied(as(db, service, "delete from payment_events"));
  });
  it("rejects a duplicate transaction signature", async () => {
    await expectDenied(as(db, service, "update payments set transaction_signature = 'sig1' where reference = 'pay_ref_2'"));
  });
});

describe("payment_requests", () => {
  let requestId: string;
  beforeAll(async () => {
    const r = await as<{ id: string }>(
      db,
      alice,
      `insert into payment_requests (reference, requester_user_id, payer_username, amount_value, currency_code, amount_mode, expires_at)
       values ('req_1', $1, 'bobby', 10, 'USD', 'fiat', now() + interval '1 day') returning id`,
      [ALICE],
    );
    requestId = r[0].id;
  });
  it("is readable by the requester and the addressed payer only", async () => {
    expect(await as(db, alice, "select * from payment_requests")).toHaveLength(1);
    expect(await as(db, bob, "select * from payment_requests")).toHaveLength(1);
    expect(await as(db, merch, "select * from payment_requests")).toHaveLength(0);
    await expectDenied(as(db, guest, "select * from payment_requests"));
  });
  it("is writable by the requester only", async () => {
    await expectDenied(as(db, bob, "insert into payment_requests (reference, requester_user_id, amount_value, currency_code, amount_mode, expires_at) values ('req_2', $1, 1, 'USD', 'fiat', now())", [ALICE]));
    expect(await as(db, bob, "update payment_requests set description = 'x' where id = $1 returning id", [requestId])).toHaveLength(0);
    await expectDenied(as(db, alice, "update payment_requests set status = 'paid' where id = $1", [requestId]));
  });
});

describe("refunds", () => {
  it("lets the receiving merchant create a pending refund and the payer read it", async () => {
    const ins = await as(
      db,
      merch,
      "insert into refunds (original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units) values ($1, $2, 'payerwallet', 1000) returning id",
      [paymentId, MERCH],
    );
    expect(ins).toHaveLength(1);
    expect(await as(db, alice, "select * from refunds")).toHaveLength(1);
    expect(await as(db, bob, "select * from refunds")).toHaveLength(0);
    await expectDenied(as(db, guest, "select * from refunds"));
  });
  it("blocks refunds for payments the merchant did not receive", async () => {
    await expectDenied(as(db, merch2, "insert into refunds (original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units) values ($1, $2, 'w', 1)", [paymentId, MERCH2]));
    await expectDenied(as(db, alice, "insert into refunds (original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units) values ($1, $2, 'w', 1)", [paymentId, ALICE]));
  });
  it("blocks client set status or signature, and client updates", async () => {
    await expectDenied(as(db, merch, "insert into refunds (original_payment_id, merchant_user_id, recipient_wallet_address, amount_usdc_base_units, status) values ($1, $2, 'w', 1, 'completed')", [paymentId, MERCH]));
    await expectDenied(as(db, merch, "update refunds set status = 'completed'"));
  });
});

describe("server only tables", () => {
  const tables = ["wallet_challenges", "token_eligibility_snapshots", "idempotency_records", "audit_events", "rate_limit_counters"];
  for (const t of tables) {
    it(`${t} is inaccessible to guests and signed in users`, async () => {
      await expectDenied(as(db, guest, `select * from ${t}`));
      await expectDenied(as(db, alice, `select * from ${t}`));
      await expectDenied(as(db, alice, `delete from ${t}`));
    });
  }
  it("service role can use them", async () => {
    await as(db, service, "insert into audit_events (event_type) values ('test')");
    expect(await as(db, service, "select * from audit_events")).toHaveLength(1);
    await expectDenied(as(db, service, "delete from audit_events"));
  });
  it("server functions cannot be called by clients", async () => {
    await expectDenied(as(db, alice, "select consume_rate_limit('k', 60, 1)"));
    await expectDenied(as(db, guest, "select consume_rate_limit('k', 60, 1)"));
    await expectDenied(as(db, alice, "select consume_wallet_challenge(gen_random_uuid(), 'h', 'w', 'login')"));
  });
});
