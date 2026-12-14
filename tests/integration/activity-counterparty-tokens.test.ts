import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PaymentStore } from "@/lib/payments/store";
import { buildRow } from "@/features/activity/logic";
import type { ActivityItem } from "@/lib/invoices/types";
import { as, createDb } from "./db-harness";
import { IDS, newPayment, pgliteRpc, seedUsers } from "./payments-harness";
import { PAYER, RECIPIENT } from "../fixtures/solana";

const FILE = "20261231040000_activity_counterparty_tokens.sql";
const svc = { role: "service_role" } as const;
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const GUEST = "GuestWallet111111111111111111111111111111AbCd";
const list = async (db: Awaited<ReturnType<typeof createDb>>, user: string) =>
  ((await as<{ r: ActivityItem[] }>(db, svc, "select public.list_user_payments($1, 50) r", [user]))[0].r);

describe("activity counterparty address and input token (database)", () => {
  it("the migration adds the three nullable columns", async () => {
    const db = await createDb();
    const cols = await db.query<{ column_name: string; is_nullable: string }>(
      "select column_name, is_nullable from information_schema.columns where table_name = 'payments' and column_name in ('input_symbol','input_name','input_decimals') order by 1",
    );
    expect(cols.rows).toEqual([
      { column_name: "input_decimals", is_nullable: "YES" },
      { column_name: "input_name", is_nullable: "YES" },
      { column_name: "input_symbol", is_nullable: "YES" },
    ]);
    await db.close();
  });

  it("returns the counterparty address for both sides and the saved token fields, never an email or id", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const store = new PaymentStore(pgliteRpc(db));
    await store.createPayment(
      newPayment({ reference: "p1", payer_wallet_address: PAYER, recipient_wallet_address: RECIPIENT, input_mint: BONK, input_symbol: "BONK", input_name: "Bonk", input_decimals: 5, output_mint: USDC }),
    );
    const sent = (await list(db, IDS.payer))[0];
    expect(sent.direction).toBe("sent");
    expect(sent.counterparty_address).toBe(RECIPIENT);
    expect(sent).toMatchObject({ input_symbol: "BONK", input_name: "Bonk", input_decimals: 5, counterparty_username: "shop" });
    const got = (await list(db, IDS.recipient))[0];
    expect(got.direction).toBe("received");
    expect(got.counterparty_address).toBe(PAYER);
    expect(Object.keys(got).sort()).not.toContain("email");
    expect(JSON.stringify(got)).not.toContain("example.test");
    expect(JSON.stringify(got)).not.toContain(IDS.payer);
    // Existing fields are still there.
    for (const k of ["reference", "payment_status", "created_at", "direction", "received_usdc_base_units", "output_mint", "output_symbol", "output_decimals", "input_mint", "input_amount_base_units", "invoice_reference", "counterparty_username"]) {
      expect(got).toHaveProperty(k);
    }
    await db.close();
  });

  it("a guest payer has no username but its address is returned", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const store = new PaymentStore(pgliteRpc(db));
    await store.createPayment(newPayment({ reference: "g1", payer_user_id: null, payer_wallet_address: GUEST, recipient_wallet_address: RECIPIENT }));
    const row = (await list(db, IDS.recipient))[0];
    expect(row.counterparty_username).toBeNull();
    expect(row.counterparty_address).toBe(GUEST);
    expect(buildRow(row, USDC, {}).details).toBe(`From: ${GUEST.slice(0, 4)}...${GUEST.slice(-4)}`);
    await db.close();
  });

  it("ignores out of range token details instead of failing the payment", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const store = new PaymentStore(pgliteRpc(db));
    await store.createPayment(newPayment({ reference: "bad1", input_symbol: "x".repeat(200), input_decimals: 99 }));
    const row = (await list(db, IDS.payer))[0];
    expect(row.input_symbol).toHaveLength(64);
    expect(row.input_decimals).toBeNull();
    await db.close();
  });

  it("keeps older rows working: null token fields, one time fill, then immutable, order fields still guarded", async () => {
    const db = await createDb(FILE);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const store = new PaymentStore(pgliteRpc(db));
    // Before the migration the function has no new fields and the application still works.
    await store.createPayment(newPayment({ reference: "old1", payer_wallet_address: PAYER, recipient_wallet_address: RECIPIENT, input_mint: BONK, output_mint: USDC }));
    const before = (await list(db, IDS.payer))[0];
    expect(before).not.toHaveProperty("counterparty_address");
    expect(buildRow({ ...before, counterparty_username: null }, USDC, {}).details).toBe("To: Guest wallet");

    await db.exec(readFileSync(new URL(`../../supabase/migrations/${FILE}`, import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL(`../../supabase/migrations/${FILE}`, import.meta.url), "utf8")); // idempotent
    const old = (await list(db, IDS.payer))[0];
    expect(old.counterparty_address).toBe(RECIPIENT);
    expect(old.input_symbol).toBeNull();
    expect(old.input_decimals).toBeNull();

    await as(db, svc, "update payments set input_symbol = 'BONK', input_decimals = 5 where reference = 'old1'");
    await expect(as(db, svc, "update payments set input_symbol = 'EVIL' where reference = 'old1'")).rejects.toThrow(/immutable/);
    await expect(as(db, svc, "update payments set input_decimals = 6 where reference = 'old1'")).rejects.toThrow(/immutable/);
    await expect(as(db, svc, "update payments set input_mint = $1 where reference = 'old1'", [USDC])).rejects.toThrow(/immutable/);
    await expect(as(db, svc, "update payments set payer_wallet_address = 'x' where reference = 'old1'")).rejects.toThrow(/immutable/);
    await db.close();
  });

  it("keeps the function private to the service role", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    await expect(as(db, { role: "authenticated", userId: IDS.payer }, "select public.list_user_payments($1, 5)", [IDS.payer])).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, "select public.list_user_payments($1, 5)", [IDS.payer])).rejects.toThrow(/permission denied/);
    await db.close();
  });
});
