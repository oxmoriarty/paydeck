import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInvoice, publishInvoice, type InvoiceDeps } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { toPublicInvoice } from "@/lib/invoices/types";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import { FxUnavailableError, type UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { PaymentStore } from "@/lib/payments/store";
import { createTargetOrder, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { createInvoiceSchema } from "@/lib/payments/schemas";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

vi.mock("server-only", () => ({}));

const svc = { role: "service_role" } as const;
const GUEST_WALLET = addr(41);
const RATES: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: Date.now(), endpoint: "fixture" };

let db: PGlite;
let invoices: InvoiceStore;
let deps: TargetDeps;
let clock = Date.now();
let rates: () => Promise<UsdRates> = async () => ({ ...RATES, fetchedAt: clock });
let keyN = 0;
const key = () => `draft-key-${++keyN}-abcdefgh`;

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

const inv = (): InvoiceDeps => ({ store: invoices, fx: { usdRates: () => rates() }, toleranceBps: 0, now: () => clock });
const draft = async (over: Partial<Parameters<typeof createInvoice>[1]> = {}) =>
  ok(await createInvoice(inv(), { merchantUserId: IDS.recipient, accountType: "merchant", description: "Order", amount: "5.00", currency: "USD", draft: true, ...over })).invoice;

const directory = (): Directory => {
  const entry = async (col: "username_normalized" | "id", v: string) => {
    const r = await as<{ id: string; username: string; display_name: string | null; account_type: "personal" | "merchant"; business_name: string | null; address: string | null }>(
      db,
      svc,
      `select p.id, p.username, p.display_name, p.account_type, m.business_name, w.address
         from profiles p left join merchant_profiles m on m.user_id = p.id left join wallets w on w.user_id = p.id where p.${col} = $1`,
      [v],
    );
    const r0 = r[0];
    return r0 ? { userId: r0.id, username: r0.username, displayName: r0.display_name, accountType: r0.account_type, businessName: r0.business_name, wallet: r0.address } : null;
  };
  return { byUsername: (n) => entry("username_normalized", n), byUserId: (id) => entry("id", id) };
};

const pay = (reference: string, userId: string | null = null) =>
  createTargetOrder(deps, {
    payer: { userId, wallet: userId ? PAYER : GUEST_WALLET },
    target: { kind: "invoice", reference },
    inputMint: WSOL,
    inputAmountBaseUnits: 100_000_000n,
    idempotencyKey: key(),
  });

beforeAll(async () => {
  db = await createDb();
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
  deps = {
    payments: {
      store: new PaymentStore(pgliteRpc(db)),
      rpc: new FakeRpc(),
      jupiter: { getOrder: (async (p: { inputMint: string; amount: string; taker?: string }) => orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker })) as never, execute: vi.fn() as never },
      market: new MarketService({
        client: {
          tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL })], [token(WSOL)]),
          topSolanaPools: async () => poolsResponse([]),
          exchangeRates: async () => ({ data: { rates: {} } }) as never,
        },
        fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
      }),
      config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
    },
    invoices: inv(),
    directory: directory(),
    secret: "test-secret-of-sufficient-length-1234",
  };
});

describe("draft creation", () => {
  it("saves a draft that keeps the chosen expiry length", async () => {
    const d = await draft({ expiry: "24h" });
    expect(d).toMatchObject({ status: "draft", expiry_seconds: 86400 });
    expect(d.reference).toMatch(/^inv_/);
  });

  it("default creation is still Awaiting Payment (open)", async () => {
    const o = ok(await createInvoice(inv(), { merchantUserId: IDS.recipient, accountType: "merchant", description: "x", amount: "5.00", currency: "USD" })).invoice;
    expect(o.status).toBe("open");
  });

  it("personal accounts cannot create drafts, and the request schema accepts only a boolean draft flag", async () => {
    expect(await createInvoice(inv(), { merchantUserId: IDS.payer, accountType: "personal", description: "x", amount: "5.00", currency: "USD", draft: true })).toMatchObject({ ok: false, status: 403 });
    const base = { description: "x", amount: "5.00", currency: "USD" };
    expect(createInvoiceSchema.safeParse({ ...base, draft: true }).success).toBe(true);
    expect(createInvoiceSchema.safeParse({ ...base, draft: "yes" }).success).toBe(false);
    expect(createInvoiceSchema.safeParse({ ...base, status: "open" }).success).toBe(false);
  });

  it("the database refuses any other starting state", async () => {
    await expect(
      as(db, svc, "select public.create_invoice($1::jsonb)", [JSON.stringify({ reference: "inv_" + "q".repeat(24), merchant_user_id: IDS.recipient, description: "x", amount_minor: "500", currency_code: "USD", settlement_target_usdc_base_units: "5000000", minimum_settlement_usdc_base_units: "5000000", expires_at: new Date(Date.now() + 1e6).toISOString(), status: "paid" })]),
    ).rejects.toThrow(/start as draft or open/);
  });
});

describe("drafts are private and not payable", () => {
  it("a guest and a signed in payer cannot create an order, and a draft looks like an unknown invoice", async () => {
    const d = await draft();
    const unknown = await pay("inv_" + "z".repeat(24));
    for (const userId of [null, IDS.payer]) {
      const r = await pay(d.reference, userId);
      expect(r).toMatchObject({ ok: false, status: 404, error: "invoice_not_found" });
      expect(JSON.stringify(r)).toBe(JSON.stringify(unknown));
    }
  });

  it("the database also refuses a payment against a draft", async () => {
    const d = await draft();
    const r = (await as<{ r: { rejected?: string } }>(
      db,
      svc,
      "select public.create_payment($1::jsonb) as r",
      [JSON.stringify({ reference: "pay_x" + keyN, payer_wallet_address: GUEST_WALLET, recipient_wallet_address: RECIPIENT, recipient_user_id: IDS.recipient, invoice_id: d.id })],
    ).catch((e) => [{ r: { rejected: String(e) } }]))[0].r;
    expect(r.rejected).toBeTruthy();
  });

  it("is never shown payable in the public projection", async () => {
    const d = await draft();
    const row = (await invoices.getInvoice(d.reference))!;
    expect(toPublicInvoice(row, clock)).toMatchObject({ status: "draft", payable: false });
  });

  it("clients cannot read drafts or move an invoice back to draft", async () => {
    const d = await draft();
    expect(await as(db, { role: "authenticated", userId: IDS.payer }, "select 1 from invoices where reference = $1", [d.reference])).toHaveLength(0);
    expect(await as(db, { role: "authenticated", userId: IDS.recipient }, "select 1 from invoices where reference = $1", [d.reference])).toHaveLength(1);
    const o = ok(await createInvoice(inv(), { merchantUserId: IDS.recipient, accountType: "merchant", description: "x", amount: "5.00", currency: "USD" })).invoice;
    await expect(as(db, svc, "update invoices set status = 'draft' where reference = $1", [o.reference])).rejects.toThrow(/cannot return to draft/);
    await expect(as(db, svc, "update invoices set status = 'paid' where reference = $1", [d.reference])).rejects.toThrow();
  });
});

describe("publish", () => {
  it("validates, recomputes the settlement from fresh rates, starts the expiry window now and makes the invoice payable", async () => {
    clock = Date.now();
    const d = await draft({ expiry: "1h" });
    expect(d.settlement_target_usdc_base_units).toBe("5000000");
    clock += 3 * 86400_000; // The draft sat for three days and did not expire.
    expect((await invoices.getInvoice(d.reference))!.status).toBe("draft");
    const prev = rates;
    rates = async () => ({ ...RATES, perUsd: { ...RATES.perUsd, USD: decimal(1) }, fetchedAt: clock });
    const p = ok(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: d.reference })).invoice;
    rates = prev;
    expect(p.status).toBe("open");
    expect(Date.parse(p.expires_at)).toBe(clock + 3600_000);
    expect(p.settlement_target_usdc_base_units).toBe("5000000");
    // Payable now. The DB clock is real, so use a real window for the payment step.
    const fresh = await draft();
    const published = ok(await publishInvoice({ ...inv(), now: () => Date.now() }, { merchantUserId: IDS.recipient, reference: fresh.reference })).invoice;
    expect(ok(await pay(published.reference)).payment.reference).toBeTruthy();
    clock = Date.now();
  });

  it("only the owner can publish, and only a draft", async () => {
    const d = await draft();
    expect(await publishInvoice(inv(), { merchantUserId: IDS.payer, reference: d.reference })).toMatchObject({ ok: false, status: 404 });
    ok(await publishInvoice({ ...inv(), now: () => Date.now() }, { merchantUserId: IDS.recipient, reference: d.reference }));
    expect(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: d.reference })).toMatchObject({ ok: false, status: 409, error: "not_draft" });
    expect(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: "inv_" + "n".repeat(24) })).toMatchObject({ ok: false, status: 404 });
  });

  it("rejects a draft whose required fields are missing", async () => {
    const blank = await draft();
    await as(db, svc, "update invoices set description = ' ' where id = $1", [blank.id]).catch(() => null);
    // The description check constraint allows whitespace only text, so the publish validation must catch it.
    const r = await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: blank.reference });
    expect(r).toMatchObject({ ok: false, status: 422, error: "description_required" });
    expect((await invoices.getInvoice(blank.reference))!.status).toBe("draft");
  });

  it("requires a linked wallet, and fails closed when rates are unavailable", async () => {
    const d = await draft();
    const saved = (await as<{ address: string }>(db, svc, "select address from wallets where user_id = $1", [IDS.recipient]))[0].address;
    await as(db, svc, "delete from wallets where user_id = $1", [IDS.recipient]);
    expect(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: d.reference })).toMatchObject({ ok: false, status: 422, error: "wallet_required" });
    await as(db, svc, "insert into wallets (user_id, address, verified_at) values ($1, $2, now())", [IDS.recipient, saved]);

    const prev = rates;
    rates = async () => {
      throw new FxUnavailableError("stale");
    };
    expect(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: d.reference })).toMatchObject({ ok: false, status: 503, error: "rates_unavailable" });
    rates = prev;
    expect((await invoices.getInvoice(d.reference))!.status).toBe("draft");
  });

  it("the SQL function validates on its own", async () => {
    const d = await draft();
    const run = async (p: object) =>
      (await as<{ r: { outcome: string } }>(db, svc, "select public.publish_invoice($1, $2, $3::jsonb) as r", [d.reference, IDS.recipient, JSON.stringify(p)]))[0].r.outcome;
    expect(await run({})).toBe("invalid");
    expect(await run({ settlement_target_usdc_base_units: "5000000", minimum_settlement_usdc_base_units: "5000000", expires_at: new Date(Date.now() - 1000).toISOString() })).toBe("invalid");
    expect((await invoices.getInvoice(d.reference))!.status).toBe("draft");
    await expect(as(db, { role: "authenticated", userId: IDS.recipient }, "select public.publish_invoice($1, $2, '{}'::jsonb)", [d.reference, IDS.recipient])).rejects.toThrow();
  });
});

describe("expiry and cancellation", () => {
  it("a draft never expires, even with a past expires_at, and is not counted as awaiting payment", async () => {
    const d = await draft();
    await as(db, svc, "update invoices set expires_at = now() - interval '1 day' where id = $1", [d.id]);
    expect((await invoices.getInvoice(d.reference))!.status).toBe("draft");
    const sales = await invoices.sales(IDS.recipient, 200);
    expect(sales.invoices.find((i) => i.reference === d.reference)?.status).toBe("draft");
    expect(sales.summary.draft_invoices).toBeGreaterThan(0);
  });

  it("a published invoice expires normally", async () => {
    const d = await draft();
    ok(await publishInvoice({ ...inv(), now: () => Date.now() }, { merchantUserId: IDS.recipient, reference: d.reference }));
    await as(db, svc, "update invoices set expires_at = now() - interval '1 second' where id = $1", [d.id]);
    expect((await invoices.getInvoice(d.reference))!.status).toBe("expired");
    expect(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: d.reference })).toMatchObject({ ok: false, status: 409 });
  });

  it("a draft can be cancelled by its owner only, and a cancelled draft cannot be published", async () => {
    const d = await draft();
    expect((await invoices.cancelInvoice(d.reference, IDS.payer)).outcome).toBe("not_found");
    expect((await invoices.cancelInvoice(d.reference, IDS.recipient)).outcome).toBe("cancelled");
    expect(await publishInvoice(inv(), { merchantUserId: IDS.recipient, reference: d.reference })).toMatchObject({ ok: false, status: 409 });
    expect((await invoices.cancelInvoice(d.reference, IDS.recipient)).outcome).toBe("not_cancellable");
  });
});

describe("existing records", () => {
  it("rows created before the migration are unchanged and stay payable", async () => {
    const dir = path.resolve(__dirname, "../../supabase/migrations");
    const last = "20261217000000_phase6_invoice_drafts.sql";
    const old = await createDb(last);
    await seedUsers(old, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
    await as(old, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
    const expires = new Date(Date.now() + 3600_000).toISOString();
    const seed = async (ref: string, status: string) => {
      await as(
        old,
        svc,
        `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code, settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, status, expires_at)
         values ($1, $2, 'Old', 500, 'USD', 5000000, 5000000, $3, $4)`,
        [ref, IDS.recipient, status, expires],
      );
    };
    await seed("inv_old_open_aaaaaaaaaaaaaaaa", "open");
    await seed("inv_old_cancelled_aaaaaaaaaaaa", "cancelled");
    await old.exec(readFileSync(path.join(dir, last), "utf8"));
    const rows = await as<{ reference: string; status: string; expiry_seconds: number | null; expires_at: string }>(old, svc, "select reference, status, expiry_seconds, expires_at from invoices order by reference");
    expect(rows.map((r) => [r.status, r.expiry_seconds])).toEqual([
      ["cancelled", null],
      ["open", null],
    ]);
    const store = new InvoiceStore(pgliteRpc(old));
    expect((await store.getInvoice("inv_old_open_aaaaaaaaaaaaaaaa"))!.status).toBe("open");
    // The migrated open row is not a draft, so it cannot be published again.
    expect((await store.publishInvoice("inv_old_open_aaaaaaaaaaaaaaaa", IDS.recipient, { settlement_target_usdc_base_units: "1", minimum_settlement_usdc_base_units: "1", settlement_tolerance_bps: 0, expires_at: expires })).outcome).toBe("not_draft");
  });
});
