import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgEnv, pgUrlConfigured, type PgEnv } from "./harness";
import { randomSignature, seedAccount, seedAdmin, submit, tag, toReview, type Account, type Row } from "./fixtures";

// Real PostgreSQL, real migrations. Skipped unless PG_TEST_URL is set.
// A Send as is payment stores token base units in payments.output_usdc_value. The activity, sales and admin
// review functions must say which token that is and must keep it out of USDC totals.
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

let env: PgEnv;
let merchant: Account;
let payer: Account;
let admin: string;

type Kind = "usdc" | "as_is";

/** A payment created through create_payment, then given the state a verified (or review) outcome leaves. */
async function payment(kind: Kind, amount: string, status: "confirmed" | "requires_review" = "confirmed", to: Account = merchant): Promise<string> {
  const reference = `pay_${tag()}`;
  const asIs = kind === "as_is";
  const body = {
    reference,
    payer_user_id: payer.id,
    payer_wallet_address: payer.wallet,
    recipient_user_id: to.id,
    recipient_wallet_address: to.wallet,
    invoice_id: null,
    input_mint: asIs ? BONK : "So11111111111111111111111111111111111111112",
    input_token_program: TOKEN_PROGRAM,
    input_amount_base_units: "100000000",
    output_mint: asIs ? BONK : USDC,
    output_token_program: TOKEN_PROGRAM,
    jupiter_request_id: "pg-fixture",
    jupiter_router: asIs ? "direct_token" : "metis",
    recent_blockhash: "Blockhash1",
    last_valid_block_height: "400000000",
    order_expires_at: new Date(Date.now() + 600_000).toISOString(),
    order_transaction: "AAAA",
    quote: asIs ? { sendAsIs: { mint: BONK, symbol: "BONK", decimals: 5, native: false, hasTransferFee: false, receivedBaseUnits: amount } } : { estimate: true },
  };
  const r = await env.pool.query("select public.create_payment($1::jsonb) as r", [JSON.stringify(body)]);
  if ((r.rows[0].r as { rejected?: string }).rejected) throw new Error(`fixture rejected: ${r.rows[0].r.rejected}`);
  await submit(env.pool, reference, randomSignature());
  if (status === "confirmed") {
    const out = await env.pool.query("select public.settle_payment($1, $2, '{}'::jsonb) as r", [reference, amount]);
    expect(out.rows[0].r.outcome).toBe("settled");
  } else {
    await toReview(env.pool, reference);
    // The detected amount that review shows is stored by verification before it asks for review.
    await env.pool.query("update payments set output_usdc_value = $2 where reference = $1", [reference, amount]);
  }
  return reference;
}

const call = async (sql: string, params: unknown[]): Promise<Row> => (await env.pool.query(sql, params)).rows[0].r as Row;

describe.skipIf(!pgUrlConfigured)("real PostgreSQL: Send as is amounts are not USDC", () => {
  beforeAll(async () => {
    env = await createPgEnv();
    merchant = await seedAccount(env.pool, "merchant");
    payer = await seedAccount(env.pool);
    admin = await seedAdmin(env.pool);
  });
  afterAll(async () => {
    await env?.close();
  });

  it("activity returns output_mint, with symbol and decimals for Send as is", async () => {
    const usdc = await payment("usdc", "2500000");
    const asIs = await payment("as_is", "1500000000");
    const items = (await call("select public.list_user_payments($1, 50) as r", [merchant.id])) as unknown as Row[];
    const byRef = (ref: string) => items.find((i) => i.reference === ref)!;
    expect(byRef(usdc)).toMatchObject({ received_usdc_base_units: "2500000", output_mint: USDC, output_symbol: null, output_decimals: null });
    expect(byRef(asIs)).toMatchObject({ received_usdc_base_units: "1500000000", output_mint: BONK, output_symbol: "BONK", output_decimals: 5 });
  });

  it("the sales USDC total leaves out Send as is payments and counts them separately", async () => {
    const m = await seedAccount(env.pool, "merchant");
    const make = (kind: Kind, amount: string) => payment(kind, amount, "confirmed", m);
    await make("usdc", "1000000");
    await make("usdc", "2000000");
    await make("as_is", "999999999999");
    const sales = await call("select public.merchant_sales($1, 50) as r", [m.id]);
    expect(sales.summary.received_usdc_base_units).toBe("3000000");
    expect(sales.summary.confirmed_payments).toBe(3);
    expect(sales.summary.sent_as_is_payments).toBe(1);
  });

  it("refunds offer nothing as USDC for a Send as is payment", async () => {
    const usdc = await payment("usdc", "1000000");
    const asIs = await payment("as_is", "1500000000");
    const u = await call("select public.payment_refunds($1) as r", [usdc]);
    const a = await call("select public.payment_refunds($1) as r", [asIs]);
    expect(u).toMatchObject({ refundable_usdc_base_units: "1000000", output_mint: USDC });
    expect(a).toMatchObject({ refundable_usdc_base_units: "0", output_mint: BONK });
  });

  it("admin review names the settlement token, with symbol and decimals for Send as is", async () => {
    const usdc = await payment("usdc", "1000000", "requires_review");
    const asIs = await payment("as_is", "1500000000", "requires_review");
    const queue = (await call("select public.admin_review_queue($1, 200) as r", [admin])) as unknown as Row[];
    const q = (ref: string) => queue.find((i) => i.reference === ref)!;
    expect(q(usdc)).toMatchObject({ settlement_mint: USDC, settlement_symbol: null, settlement_decimals: null });
    expect(q(asIs)).toMatchObject({ settlement_mint: BONK, settlement_symbol: "BONK", settlement_decimals: 5, detected_usdc_base_units: "1500000000" });
    const detail = await call("select public.admin_review_detail($1, $2) as r", [admin, asIs]);
    expect(detail.payment).toMatchObject({ settlement_mint: BONK, settlement_symbol: "BONK", settlement_decimals: 5 });
  });
});
