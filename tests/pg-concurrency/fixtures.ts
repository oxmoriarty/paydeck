import { randomBytes, randomUUID } from "node:crypto";
import bs58 from "bs58";
import type { Pool } from "pg";

/** Fixture builders that talk to a real PostgreSQL through the superuser pool (so RLS does not matter). */

export const randomAddress = () => bs58.encode(randomBytes(32));
export const randomSignature = () => bs58.encode(randomBytes(64));
export const tag = () => randomBytes(5).toString("hex");

// Loosely typed database rows for assertions.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

export type Account = { id: string; wallet: string; username: string };

export async function seedAccount(pool: Pool, type: "personal" | "merchant" = "personal", wallet: string | null = randomAddress()): Promise<Account> {
  const id = randomUUID();
  const username = `u${tag()}`;
  await pool.query("insert into auth.users (id, email) values ($1, $2)", [id, `${username}@example.test`]);
  await pool.query(
    "insert into profiles (id, username, username_normalized, account_type) values ($1, $2, $2, $3)",
    [id, username, type],
  );
  if (wallet) await pool.query("insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [id, wallet]);
  return { id, wallet: wallet ?? "", username };
}

export async function seedAdmin(pool: Pool): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into auth.users (id, email) values ($1, $2)", [id, `admin${tag()}@example.test`]);
  await pool.query("insert into admin_users (user_id) values ($1)", [id]);
  return id;
}

export type Invoice = { id: string; reference: string };

export async function seedInvoice(pool: Pool, merchant: Account, target = 1_000_000, minimum = 990_000): Promise<Invoice> {
  const reference = `inv_${tag()}`;
  const r = await pool.query(
    `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code,
       settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at)
     values ($1, $2, 'Concurrency fixture', 1000, 'USD', $3, $4, now() + interval '1 day') returning id`,
    [reference, merchant.id, target, minimum],
  );
  return { id: r.rows[0].id, reference };
}

export type PaymentRef = { id: string; reference: string };

/** create_payment as the server does it. Targets an invoice when given, otherwise a plain payment. */
export async function createPayment(pool: Pool, payer: Account, recipient: Account, invoice?: Invoice): Promise<PaymentRef> {
  const reference = `pay_${tag()}`;
  const body = {
    reference,
    payer_user_id: payer.id,
    payer_wallet_address: payer.wallet,
    recipient_user_id: recipient.id,
    recipient_wallet_address: recipient.wallet,
    invoice_id: invoice?.id ?? null,
    input_mint: "So11111111111111111111111111111111111111112",
    input_token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    input_amount_base_units: "100000000",
    output_mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    output_token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    jupiter_request_id: "pg-fixture",
    jupiter_router: "metis",
    recent_blockhash: "Blockhash1",
    last_valid_block_height: "400000000",
    order_expires_at: new Date(Date.now() + 600_000).toISOString(),
    order_transaction: "AAAA",
    quote: { estimate: true },
  };
  const r = await pool.query("select public.create_payment($1::jsonb) as r", [JSON.stringify(body)]);
  const out = r.rows[0].r as { rejected?: string; id?: string };
  if (out.rejected) throw new Error(`fixture create_payment rejected: ${out.rejected}`);
  const row = await pool.query("select id from payments where reference = $1", [reference]);
  return { id: row.rows[0].id, reference };
}

export async function submit(pool: Pool, ref: string, signature: string): Promise<void> {
  const r = await pool.query("select public.record_submission($1, $2) as r", [ref, signature]);
  if (!(r.rows[0].r as { applied: boolean }).applied) throw new Error("fixture submission was not applied");
}

export async function toReview(pool: Pool, ref: string): Promise<void> {
  const r = await pool.query(
    "select public.transition_payment($1, array['submitted'], 'requires_review', 'fixture_review') as r",
    [ref],
  );
  if (!(r.rows[0].r as { applied: boolean }).applied) throw new Error("fixture review transition was not applied");
}

/** A payment on an invoice, submitted with a fresh signature. */
export async function submittedInvoicePayment(pool: Pool, payer: Account, merchant: Account, invoice: Invoice) {
  const p = await createPayment(pool, payer, merchant, invoice);
  const signature = randomSignature();
  await submit(pool, p.reference, signature);
  return { ...p, signature };
}

export async function count(pool: Pool, sql: string, params: unknown[] = []): Promise<number> {
  const r = await pool.query(`select count(*)::int as n from (${sql}) x`, params);
  return r.rows[0].n;
}

export const events = (pool: Pool, paymentId: string, type: string) =>
  count(pool, "select 1 from payment_events where payment_id = $1 and event_type = $2", [paymentId, type]);

export async function paymentRow(pool: Pool, ref: string) {
  const r = await pool.query("select * from payments where reference = $1", [ref]);
  return r.rows[0] as Row;
}

export async function invoiceRow(pool: Pool, ref: string) {
  const r = await pool.query("select * from invoices where reference = $1", [ref]);
  return r.rows[0] as Row;
}
