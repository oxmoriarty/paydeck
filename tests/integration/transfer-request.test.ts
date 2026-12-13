import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { InvoiceStore } from "@/lib/invoices/store";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { DIRECT_TOKEN_ROUTER, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { createTargetOrder, resolveAddressRecipient, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { resolveTransferRequest } from "@/lib/payments/transfer-request";
import { MEMO_PROGRAM } from "@/lib/solana/transfer";
import { orderRequestSchema } from "@/lib/payments/schemas";
import { deriveAta, WRAPPED_SOL_MINT } from "@/lib/solana/ata";
import { parseTransaction } from "@/lib/solana/transaction";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Send as is (decision K). CoinGecko, Jupiter and RPC are labelled doubles. Nothing here touches a network. */
const TOKEN_MINT = addr(77);
const svc = { role: "service_role" } as const;
const RATES: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: Date.now(), endpoint: "fixture" };

let db: PGlite;
let payments: PaymentStore;
let rpc: FakeRpc;
let getOrder: ReturnType<typeof vi.fn>;
let jupiterExecute: ReturnType<typeof vi.fn>;
let checkEligibility: ReturnType<typeof vi.fn>;
let deps: TargetDeps;
let keyN = 0;
const key = () => `asis-key-${++keyN}-abcdefgh`;
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
});

function market(o: { owner?: string; ext?: unknown[]; price?: string | null; feeSupport?: boolean; decimals?: number } = {}) {
  const price = o.price === undefined ? "2" : o.price;
  return new MarketService({
    client: {
      tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: TOKEN_MINT, price })], [token(TOKEN_MINT, { symbol: "FIX", decimals: o.decimals ?? 6 })]),
      exchangeRates: async () => ({ data: { rates: {} } }) as never,
    },
    fetchMints: async (mints) => mints.map(() => mintAccount(o.owner ?? TOKEN_PROGRAM, o.ext as never, o.decimals ?? 6)),
    transferFeeSupport: o.feeSupport ?? true,
  });
}

function build(over: { market?: PaymentDeps["market"]; feeSupport?: boolean } = {}) {
  rpc = new FakeRpc();
  rpc.ataExists = true;
  getOrder = vi.fn(async () => {
    throw new Error("Jupiter must not be called for Send as is");
  });
  jupiterExecute = vi.fn();
  checkEligibility = vi.fn(async () => {
    throw new Error("Swap eligibility (route, liquidity, price impact) must not be consulted for Send as is");
  });
  const m = over.market ?? (market() as PaymentDeps["market"]);
  const pay: PaymentDeps = {
    store: payments,
    rpc,
    jupiter: { getOrder: getOrder as never, execute: jupiterExecute as never },
    market: { checkEligibility: checkEligibility as never, snapshot: m.snapshot?.bind(m), inspectMints: m.inspectMints?.bind(m) },
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60, transferFeeSupport: over.feeSupport },
  };
  const directory: Directory = { byUsername: async () => null, byUserId: async () => ({ userId: IDS.recipient, username: "shop", displayName: null, accountType: "merchant", businessName: "Shop Ltd", wallet: RECIPIENT }) };
  deps = {
    payments: pay,
    invoices: { store: new InvoiceStore(pgliteRpc(db)), fx: { usdRates: async () => ({ ...RATES, fetchedAt: Date.now() }) }, toleranceBps: 50 },
    directory,
    addressChain: { getAccountOwnerInfo: async () => null },
    secret: "test-secret-of-sufficient-length-1234",
  };
}

const fundToken = async (wallet: string, amount: bigint, program = TOKEN_PROGRAM) => {
  rpc.tokenAccounts.set(await deriveAta(wallet, program, TOKEN_MINT), { mint: TOKEN_MINT, owner: wallet, amount, state: "initialized" });
};


const REF1 = addr(41);
const payer = { userId: IDS.payer, wallet: PAYER };
const uri = (q: string) => `solana:${RECIPIENT}${q}`;
const ordered = async (r: Awaited<ReturnType<typeof resolveTransferRequest>>, extra: Record<string, unknown> = {}) => {
  const t = ok(r).transfer;
  return createTargetOrder(deps, {
    payer,
    target: { kind: "address", reference: t.recipient.reference },
    inputMint: t.token.mint,
    inputAmountBaseUnits: BigInt(t.amountBaseUnits),
    recipientGets: t.token.mint === USDC ? undefined : "send_as_is",
    extras: { references: t.references, memo: t.memo ?? undefined },
    idempotencyKey: key(),
    ...extra,
  });
};

describe("Solana Pay transfer request: resolve", () => {
  beforeEach(async () => {
    build();
    await fundToken(PAYER, 10_000_000n);
  });

  it("locks recipient, token and the exact token amount with no fiat conversion or price in the amount", async () => {
    const t = ok(await resolveTransferRequest(deps, payer, uri(`?amount=1.5&spl-token=${TOKEN_MINT}&reference=${REF1}&label=Shop&memo=inv-9`))).transfer;
    expect(t).toMatchObject({
      recipient: { address: RECIPIENT },
      token: { mint: TOKEN_MINT, symbol: "FIX", decimals: 6, native: false },
      amountBaseUnits: "1500000",
      amountText: "1.5",
      references: [REF1],
      memo: "inv-9",
      label: "Shop",
    });
    expect(getOrder).not.toHaveBeenCalled();
    expect(checkEligibility).not.toHaveBeenCalled();
  });

  it("USDC needs no market data at all", async () => {
    build({ market: { checkEligibility: checkEligibility as never } });
    rpc.tokenAccounts.set(await deriveAta(PAYER, TOKEN_PROGRAM, USDC), { mint: USDC, owner: PAYER, amount: 5_000_000n, state: "initialized" });
    expect(ok(await resolveTransferRequest(deps, payer, uri(`?amount=2.5&spl-token=${USDC}`))).transfer).toMatchObject({ token: { symbol: "USDC", decimals: 6 }, amountBaseUnits: "2500000" });
  });

  it("native SOL when spl-token is absent", async () => {
    build({ market: new MarketService({ client: { tokenPools: async () => poolsResponse([pool({ address: "PoolS", mint: WRAPPED_SOL_MINT, price: "150" })], [token(WRAPPED_SOL_MINT, { symbol: "SOL", decimals: 9 })]), exchangeRates: async () => ({ data: { rates: {} } }) as never }, fetchMints: async () => [] }) });
    rpc.solLamports = 10_000_000_000n;
    expect(ok(await resolveTransferRequest(deps, payer, uri("?amount=0.5"))).transfer).toMatchObject({ token: { native: true, decimals: 9 }, amountBaseUnits: "500000000" });
  });

  it("blocks with a clear reason when the payer holds too little of the requested token", async () => {
    const r = await resolveTransferRequest(deps, payer, uri(`?amount=10.000001&spl-token=${TOKEN_MINT}`));
    expect(r).toMatchObject({ ok: false, status: 422, error: "insufficient_token" });
    expect((r as { message: string }).message).toBe("You need 10.000001 FIX for this request, but your wallet has 10 FIX.");
  });

  it("blocks native SOL the payer cannot cover", async () => {
    build({ market: new MarketService({ client: { tokenPools: async () => poolsResponse([pool({ address: "PoolS", mint: WRAPPED_SOL_MINT, price: "150" })], [token(WRAPPED_SOL_MINT, { symbol: "SOL", decimals: 9 })]), exchangeRates: async () => ({ data: { rates: {} } }) as never }, fetchMints: async () => [] }) });
    rpc.solLamports = 100_000n;
    expect(await resolveTransferRequest(deps, payer, uri("?amount=1"))).toMatchObject({ ok: false, error: "insufficient_token" });
  });

  it("refuses more decimals than the token has", async () => {
    expect(await resolveTransferRequest(deps, payer, uri(`?amount=1.0000001&spl-token=${TOKEN_MINT}`))).toMatchObject({ ok: false, error: "amount_invalid" });
  });

  it("refuses a transaction request, a request to your own wallet and an unusable token", async () => {
    expect(await resolveTransferRequest(deps, payer, "solana:https://shop.example/pay")).toMatchObject({ ok: false, error: "transaction_request" });
    expect(await resolveTransferRequest(deps, payer, `solana:${PAYER}?amount=1`)).toMatchObject({ ok: false, error: "self_payment" });
    build({ market: market({ price: null }) });
    await fundToken(PAYER, 10_000_000n);
    expect(await resolveTransferRequest(deps, payer, uri(`?amount=1&spl-token=${TOKEN_MINT}`))).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
  });

  it("applies address safety to the recipient", async () => {
    deps.addressChain = { getAccountOwnerInfo: async () => ({ owner: "SomeProgram1111111111111111111111111111111", executable: true }) };
    expect(await resolveTransferRequest(deps, payer, uri("?amount=1"))).toMatchObject({ ok: false, error: "address_program" });
    expect(await resolveAddressRecipient(deps, payer, RECIPIENT)).toMatchObject({ ok: false });
  });
});

describe("Solana Pay transfer request: the order", () => {
  beforeEach(async () => {
    build();
    await fundToken(PAYER, 10_000_000n);
  });

  it("builds a direct transfer of the exact token amount with the reference and memo in the transaction", async () => {
    const r = ok(await ordered(await resolveTransferRequest(deps, payer, uri(`?amount=1.5&spl-token=${TOKEN_MINT}&reference=${REF1}&memo=inv-9`))));
    expect(r.quote).toMatchObject({ router: DIRECT_TOKEN_ROUTER, sendAsIs: { receivedBaseUnits: "1500000" } });
    expect(r.payment).toMatchObject({ inputAmountBaseUnits: "1500000" });
    const keys = parseTransaction(r.transaction as string).accountKeys;
    expect(keys).toContain(REF1);
    expect(keys).toContain(MEMO_PROGRAM);
    const bytes = Buffer.from(r.transaction as string, "base64");
    expect(bytes.includes(Buffer.from("inv-9"))).toBe(true);
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("USDC request is a direct USDC transfer with references and memo", async () => {
    rpc.tokenAccounts.set(await deriveAta(PAYER, TOKEN_PROGRAM, USDC), { mint: USDC, owner: PAYER, amount: 5_000_000n, state: "initialized" });
    const r = ok(await ordered(await resolveTransferRequest(deps, payer, uri(`?amount=2&spl-token=${USDC}&reference=${REF1}&memo=hi`))));
    const keys = parseTransaction(r.transaction as string).accountKeys;
    expect(keys).toContain(REF1);
    expect(keys).toContain(MEMO_PROGRAM);
  });

  it("refuses references or a memo on a swap, and a reference equal to the payer", async () => {
    const t = ok(await resolveTransferRequest(deps, payer, uri(`?amount=1&spl-token=${TOKEN_MINT}`))).transfer;
    const base = { payer, target: { kind: "address" as const, reference: t.recipient.reference }, inputMint: TOKEN_MINT, inputAmountBaseUnits: 1_000_000n, idempotencyKey: key() };
    expect(await createTargetOrder(deps, { ...base, recipientGets: "convert_usdc", extras: { memo: "x" } })).toMatchObject({ ok: false, error: "transfer_request_unsupported" });
    expect(await createTargetOrder(deps, { ...base, recipientGets: "send_as_is", idempotencyKey: key(), extras: { references: [PAYER] } })).toMatchObject({ ok: false, error: "reference_invalid" });
  });

  it("the order schema accepts references and a memo only for an address payment", () => {
    const adr = `adr_${"a".repeat(30)}.${"b".repeat(30)}`;
    const rcp = `rcp_${"a".repeat(30)}.${"b".repeat(30)}`;
    const base = { inputMint: TOKEN_MINT, inputAmountBaseUnits: "1", idempotencyKey: "abcdefgh1", references: [REF1], memo: "x" };
    expect(orderRequestSchema.safeParse({ ...base, addressReference: adr, recipientGets: "send_as_is" }).success).toBe(true);
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: rcp }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, addressReference: adr, recipientGets: "convert_usdc" }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, addressReference: adr, memo: "a\nb" }).success).toBe(false);
  });
});
