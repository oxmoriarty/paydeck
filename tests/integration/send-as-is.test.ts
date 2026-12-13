import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { createInvoice } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { createOrder, DIRECT_TOKEN_ROUTER, executePayment, ORDER_UPDATED_MESSAGE, reconcilePayment, WALLET_CHANGED_MESSAGE, type PaymentDeps } from "@/lib/payments/service";
import { LIGHTHOUSE_PROGRAM, type DecodedInstruction } from "@/lib/solana/message-compare";
import { modifiedTx } from "../fixtures/message";
import { PaymentStore } from "@/lib/payments/store";
import { createTargetOrder, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { orderRequestSchema } from "@/lib/payments/schemas";
import { deriveAta, WRAPPED_SOL_MINT } from "@/lib/solana/ata";
import { TOKEN_2022_PROGRAM } from "@/lib/solana/mint-policy";
import { parseTransaction } from "@/lib/solana/transaction";
import type { ParsedTx } from "@/lib/solana/rpc";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, BLOCKHASH, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Send as is (decision K). CoinGecko, Jupiter and RPC are labelled doubles. Nothing here touches a network. */
const TOKEN_MINT = addr(77);
const SOL_RENT0 = 2_039_280n; // FakeRpc returns this for every rent query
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
let sigN = 0;
let walletSig = new Uint8Array(64);
let SIG = "";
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

const feeState = (bps: number, max = "1000000000") => ({
  extension: "transferFeeConfig",
  state: {
    olderTransferFee: { epoch: 0, transferFeeBasisPoints: bps, maximumFee: max },
    newerTransferFee: { epoch: 0, transferFeeBasisPoints: bps, maximumFee: max },
  },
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
  sigN += 1;
  walletSig = new Uint8Array(64).fill(sigN);
  SIG = bs58.encode(walletSig);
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
    secret: "test-secret-of-sufficient-length-1234",
  };
}

const fundToken = async (wallet: string, amount: bigint, program = TOKEN_PROGRAM) => {
  rpc.tokenAccounts.set(await deriveAta(wallet, program, TOKEN_MINT), { mint: TOKEN_MINT, owner: wallet, amount, state: "initialized" });
};

const send = (over: Partial<Parameters<typeof createOrder>[1]> = {}) =>
  createOrder(deps.payments, {
    payer: { userId: IDS.payer, wallet: PAYER },
    recipient: { userId: IDS.recipient, wallet: RECIPIENT },
    inputMint: TOKEN_MINT,
    inputAmountBaseUnits: 1_500_000n,
    recipientGets: "send_as_is",
    idempotencyKey: key(),
    ...over,
  });

/** TransferChecked: instruction id 12, u64 LE amount, u8 decimals. */
function transferChecked(tx: string, decimals: number): bigint {
  const bytes = Buffer.from(tx, "base64");
  for (let i = 0; i + 10 <= bytes.length; i++) if (bytes[i] === 12 && bytes[i + 9] === decimals) return bytes.readBigUInt64LE(i + 1);
  throw new Error("no TransferChecked");
}

async function signedAndSent(reference: string, tx: string, requestId: string) {
  const signed = Buffer.from(tx, "base64");
  signed.set(walletSig, 1);
  return ok(await executePayment(deps.payments, { userId: IDS.payer, reference, requestId, signedTransaction: signed.toString("base64"), idempotencyKey: key() }));
}

/** A finalized parsed transfer of an SPL token into the recipient's token account. */
async function tokenTx(o: { received: string; before?: string; payerBefore?: string; payerAfter?: string; program?: string; fee?: number; payerLamportsAfter?: number }): Promise<ParsedTx> {
  const program = o.program ?? TOKEN_PROGRAM;
  const ata = await deriveAta(RECIPIENT, program, TOKEN_MINT);
  const payerAta = await deriveAta(PAYER, program, TOKEN_MINT);
  const fee = o.fee ?? 5000;
  const bal = (accountIndex: number, owner: string, amount: string) => ({ accountIndex, mint: TOKEN_MINT, owner, programId: program, uiTokenAmount: { amount, decimals: 6 } });
  return {
    slot: 1,
    meta: {
      err: null,
      fee,
      innerInstructions: [],
      preBalances: [2_000_000_000, 0, 0],
      postBalances: [o.payerLamportsAfter ?? 2_000_000_000 - fee, 0, 0],
      preTokenBalances: [bal(2, PAYER, o.payerBefore ?? "10000000"), ...(o.before === undefined ? [] : [bal(1, RECIPIENT, o.before)])],
      postTokenBalances: [bal(2, PAYER, o.payerAfter ?? String(10_000_000 - 1_500_000)), bal(1, RECIPIENT, String(BigInt(o.before ?? "0") + BigInt(o.received)))],
    },
    transaction: {
      signatures: [SIG],
      message: { recentBlockhash: BLOCKHASH, accountKeys: [{ pubkey: PAYER, signer: true }, { pubkey: ata, signer: false }, { pubkey: payerAta, signer: false }], instructions: [] },
    },
  };
}

describe("Send as is: the order", () => {
  beforeEach(async () => {
    build();
    await fundToken(PAYER, 10_000_000n);
  });

  it("transfers the exact token with TransferChecked and never touches Jupiter or swap eligibility", async () => {
    const r = ok(await send());
    expect(getOrder).not.toHaveBeenCalled();
    expect(checkEligibility).not.toHaveBeenCalled();
    expect(transferChecked(r.transaction as string, 6)).toBe(1_500_000n);
    expect(parseTransaction(r.transaction as string).accountKeys).toEqual(expect.arrayContaining([TOKEN_MINT, RECIPIENT === PAYER ? "" : PAYER]));
    expect(r.quote).toMatchObject({
      direct: true,
      router: DIRECT_TOKEN_ROUTER,
      inputMint: TOKEN_MINT,
      inputAmountBaseUnits: "1500000",
      sendAsIs: { mint: TOKEN_MINT, symbol: "FIX", decimals: 6, native: false, hasTransferFee: false, receivedBaseUnits: "1500000" },
    });
    const row = await payments.get(r.payment.reference);
    expect(row).toMatchObject({
      jupiter_router: DIRECT_TOKEN_ROUTER,
      input_mint: TOKEN_MINT,
      output_mint: TOKEN_MINT,
      input_token_program: TOKEN_PROGRAM,
      output_token_program: TOKEN_PROGRAM,
      invoice_id: null,
      recipient_wallet_address: RECIPIENT,
      payment_status: "awaiting_signature",
    });
  });

  it("the destination is the recipient's token account for that mint, derived on the server", async () => {
    const r = ok(await send());
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, TOKEN_MINT);
    expect(parseTransaction(r.transaction as string).accountKeys).toContain(ata);
  });

  it("creates the recipient's token account when missing and the payer pays the rent, read from RPC", async () => {
    rpc.ataExists = false;
    const r = ok(await send());
    expect(r.quote?.ata).toMatchObject({ recipientUsdcAccountExists: false, rentLamports: SOL_RENT0.toString(), senderPays: true });
    expect(r.quote?.totalSenderCost.solLamports).toBe((5000n + SOL_RENT0).toString());
    expect(Buffer.from(r.transaction as string, "base64").includes(Buffer.from([1]))).toBe(true);
  });

  it("blocks with the exact SOL message when fee plus rent plus margin is not covered", async () => {
    rpc.ataExists = false;
    rpc.solLamports = 5000n + SOL_RENT0 + 10_000n - 1n;
    expect(await send()).toMatchObject({ ok: false, status: 422, error: "insufficient_sol" });
    rpc.solLamports = 5000n + SOL_RENT0 + 10_000n;
    ok(await send());
  });

  it("refuses when the payer holds too little of the token", async () => {
    await fundToken(PAYER, 1_499_999n);
    expect(await send()).toMatchObject({ ok: false, status: 422, error: "insufficient_token", detail: { requiredInputBaseUnits: "1500000", spendableBaseUnits: "1499999" } });
  });

  it("paying yourself is refused", async () => {
    expect(await send({ recipient: { userId: IDS.payer, wallet: PAYER } })).toMatchObject({ ok: false, error: "self_payment" });
  });

  it("USDC and invoices ignore the choice: USDC stays a direct USDC transfer, an invoice keeps the swap path", async () => {
    rpc.tokenAccounts.set(await deriveAta(PAYER, TOKEN_PROGRAM, USDC), { mint: USDC, owner: PAYER, amount: 9_000_000n, state: "initialized" });
    const usdc = ok(await send({ inputMint: USDC, inputAmountBaseUnits: 1_000_000n }));
    expect(usdc.quote?.router).toBe("direct_usdc");
    expect(usdc.quote?.sendAsIs).toBeUndefined();
    const inv = ok(await createInvoice(deps.invoices, { merchantUserId: IDS.recipient, accountType: "merchant", description: "Order", amount: "5.00", currency: "USD" })).invoice;
    // With a non USDC token the invoice goes down the swap path (which consults swap eligibility, mocked to refuse here).
    const r = await createTargetOrder(deps, { payer: { userId: IDS.payer, wallet: PAYER }, target: { kind: "invoice", reference: inv.reference }, inputMint: TOKEN_MINT, recipientGets: "send_as_is", idempotencyKey: key() });
    expect(r).toMatchObject({ ok: false, error: "market_unavailable" });
    expect(checkEligibility).toHaveBeenCalled();
  });

  it("the request schema refuses send_as_is for an invoice and accepts it for a recipient", () => {
    const base = { inputMint: TOKEN_MINT, idempotencyKey: "abcdefgh-12345" };
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: `inv_${"a".repeat(24)}`, recipientGets: "send_as_is" }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: `inv_${"a".repeat(24)}`, recipientGets: "convert_usdc" }).success).toBe(true);
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: `rcp_${"a".repeat(24)}.${"b".repeat(24)}`, inputAmountBaseUnits: "5", recipientGets: "send_as_is" }).success).toBe(true);
    expect(orderRequestSchema.safeParse({ ...base, recipientReference: `rcp_${"a".repeat(24)}.${"b".repeat(24)}`, inputAmountBaseUnits: "5", recipientGets: "swap" }).success).toBe(false);
  });
});

describe("Send as is: price and Token-2022 policy", () => {
  const codes = (r: unknown) => ((r as { reasons?: { code: string }[] }).reasons ?? []).map((x) => x.code);

  it.each([
    ["a transfer hook", "transferHook", "EXT_TRANSFER_HOOK"],
    ["confidential transfers", "confidentialTransferMint", "EXT_CONFIDENTIAL_TRANSFER"],
    ["a non transferable token", "nonTransferable", "EXT_NON_TRANSFERABLE"],
    ["an unknown extension", "somethingNew", "EXT_UNSUPPORTED"],
  ])("rejects %s", async (_label, extension, code) => {
    build({ market: market({ owner: TOKEN_2022_PROGRAM, ext: [{ extension }] }) });
    await fundToken(PAYER, 10_000_000n, TOKEN_2022_PROGRAM);
    const r = await send();
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect(codes(r)).toEqual([code]);
  });

  it("accepts a Token-2022 mint with metadata only extensions, and uses the Token-2022 program", async () => {
    build({ market: market({ owner: TOKEN_2022_PROGRAM, ext: [{ extension: "metadataPointer" }, { extension: "tokenMetadata" }] }) });
    await fundToken(PAYER, 10_000_000n, TOKEN_2022_PROGRAM);
    const r = ok(await send());
    expect(parseTransaction(r.transaction as string).accountKeys).toContain(TOKEN_2022_PROGRAM);
    expect(await payments.get(r.payment.reference)).toMatchObject({ input_token_program: TOKEN_2022_PROGRAM, output_token_program: TOKEN_2022_PROGRAM });
  });

  it("a transfer fee token is rejected unless TOKEN_2022_TRANSFER_FEE_SUPPORT is on", async () => {
    build({ market: market({ owner: TOKEN_2022_PROGRAM, ext: [feeState(100)], feeSupport: true }), feeSupport: false });
    await fundToken(PAYER, 10_000_000n, TOKEN_2022_PROGRAM);
    expect(codes(await send())).toEqual(["EXT_TRANSFER_FEE"]);
    build({ market: market({ owner: TOKEN_2022_PROGRAM, ext: [feeState(100)], feeSupport: false }), feeSupport: true });
    await fundToken(PAYER, 10_000_000n, TOKEN_2022_PROGRAM);
    expect(codes(await send())).toEqual(["EXT_TRANSFER_FEE"]);
  });

  it("with the flag on, the payer adds the token fee on top so the recipient gets exactly the amount", async () => {
    build({ market: market({ owner: TOKEN_2022_PROGRAM, ext: [feeState(100)] }), feeSupport: true });
    await fundToken(PAYER, 10_000_000n, TOKEN_2022_PROGRAM);
    const r = ok(await send({ inputAmountBaseUnits: 1_000_000n }));
    // gross - ceil(gross * 1%) >= 1_000_000 with the smallest such gross
    const gross = BigInt(r.quote?.inputAmountBaseUnits as string);
    expect(gross - (gross * 100n + 9_999n) / 10_000n).toBeGreaterThanOrEqual(1_000_000n);
    expect(gross - 1n - ((gross - 1n) * 100n + 9_999n) / 10_000n).toBeLessThan(1_000_000n);
    expect(transferChecked(r.transaction as string, 6)).toBe(gross);
    expect(r.quote?.sendAsIs).toMatchObject({ hasTransferFee: true, receivedBaseUnits: "1000000" });
    expect(r.quote?.tokenTransferFee).toMatchObject({ intendedNetBaseUnits: "1000000" });
    expect(r.payment.inputAmountBaseUnits).toBe(gross.toString());
  });

  it("blocks when CoinGecko has no price, a stale price or is unavailable", async () => {
    // A pool with no price is malformed market data. A token CoinGecko has no pool for has no price at all.
    build({ market: market({ price: null }) });
    await fundToken(PAYER, 10_000_000n);
    expect(await send()).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    const noPool = new MarketService({
      client: { tokenPools: async () => poolsResponse([], [token(TOKEN_MINT)]), exchangeRates: async () => ({ data: { rates: {} } }) as never },
      fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM, undefined, 6)),
    });
    build({ market: noPool });
    await fundToken(PAYER, 10_000_000n);
    expect(codes(await send())).toEqual(["PRICE_MISSING"]);

    const fresh = market();
    const snap = await fresh.snapshot(TOKEN_MINT, 0);
    build({ market: { checkEligibility: checkEligibility as never, snapshot: async () => ({ ...(snap as NonNullable<typeof snap>), fetchedAt: Date.now() - 10 * 60_000 }), inspectMints: fresh.inspectMints.bind(fresh) } });
    await fundToken(PAYER, 10_000_000n);
    expect(codes(await send())).toEqual(["PRICE_STALE"]);

    build({ market: { checkEligibility: checkEligibility as never, snapshot: async () => null, inspectMints: fresh.inspectMints.bind(fresh) } });
    await fundToken(PAYER, 10_000_000n);
    expect(await send()).toMatchObject({ ok: false, status: 503, error: "market_unavailable" });
  });

  it("blocks when the mint cannot be inspected on chain", async () => {
    build({ market: { checkEligibility: checkEligibility as never, snapshot: market().snapshot.bind(market()), inspectMints: async () => new Map([[TOKEN_MINT, null]]) } as never });
    await fundToken(PAYER, 10_000_000n);
    expect(await send()).toMatchObject({ ok: false, status: 503, error: "market_unavailable" });
  });
});

describe("Send as is: native SOL", () => {
  const solMarket = () =>
    new MarketService({
      client: {
        tokenPools: async () => poolsResponse([pool({ address: "PoolS", mint: WRAPPED_SOL_MINT, price: "150" })], [token(WRAPPED_SOL_MINT, { symbol: "SOL", decimals: 9 })]),
        exchangeRates: async () => ({ data: { rates: {} } }) as never,
      },
      fetchMints: async () => {
        throw new Error("a native SOL transfer has no mint to inspect");
      },
    });
  const sendSol = (amount: bigint) => send({ inputMint: WRAPPED_SOL_MINT, inputAmountBaseUnits: amount });

  beforeEach(() => {
    build({ market: solMarket() });
    rpc.solLamports = 10_000_000_000n;
  });

  it("is a System Program transfer to the recipient wallet, with no token accounts", async () => {
    const r = ok(await sendSol(1_000_000_000n));
    const keys = parseTransaction(r.transaction as string).accountKeys;
    expect(keys).toEqual([PAYER, RECIPIENT, "11111111111111111111111111111111"]);
    const bytes = Buffer.from(r.transaction as string, "base64");
    expect(bytes.readBigUInt64LE(bytes.length - 8)).toBe(1_000_000_000n);
    expect(r.quote).toMatchObject({ router: DIRECT_TOKEN_ROUTER, sendAsIs: { native: true, decimals: 9, receivedBaseUnits: "1000000000" } });
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("keeps a fee reserve: amount plus fee plus margin plus the rent exempt minimum must be covered", async () => {
    const amount = 1_000_000_000n;
    const need = amount + 5000n + 10_000n + SOL_RENT0;
    rpc.solLamports = need - 1n;
    expect(await sendSol(amount)).toMatchObject({ ok: false, status: 422, error: "insufficient_sol" });
    rpc.solLamports = need;
    ok(await sendSol(amount));
  });

  it("refuses an amount too small to open a wallet that has no SOL", async () => {
    const poor = rpc as unknown as { getBalance: (a: string) => Promise<bigint> };
    const original = poor.getBalance.bind(rpc);
    poor.getBalance = async (a: string) => (a === RECIPIENT ? 0n : original(a));
    expect(await sendSol(SOL_RENT0 - 1n)).toMatchObject({ ok: false, status: 422, error: "amount_below_minimum" });
    ok(await sendSol(SOL_RENT0));
  });
});

describe("Send as is: verification of the finalized transaction", () => {
  beforeEach(async () => {
    build();
    await fundToken(PAYER, 10_000_000n);
  });

  async function placed(amount = 1_500_000n) {
    const r = ok(await send({ inputAmountBaseUnits: amount }));
    await signedAndSent(r.payment.reference, r.transaction as string, r.requestId as string);
    return r;
  }

  it("settles only after the finalized transaction shows the exact token amount, and records the token amount", async () => {
    const r = await placed();
    expect(rpc.sent).toHaveLength(1);
    expect(jupiterExecute).not.toHaveBeenCalled();
    expect((await payments.get(r.payment.reference))?.payment_status).not.toBe("confirmed");
    rpc.finalize(SIG, await tokenTx({ received: "1500000" }));
    const done = ok(await reconcilePayment(deps.payments, r.payment.reference));
    expect(done.payment).toMatchObject({ status: "confirmed", verification: "verified", receivedUsdcBaseUnits: "1500000" });
    expect(await payments.get(r.payment.reference)).toMatchObject({ output_mint: TOKEN_MINT, payment_status: "confirmed" });
  });

  it.each([
    ["less than ordered", "1499999", "verification_amount_mismatch"],
    ["more than ordered", "1500001", "verification_amount_mismatch"],
    ["nothing", "0", "verification_no_amount_received"],
  ])("never confirms a transfer that delivered %s", async (_l, received, code) => {
    const r = await placed();
    rpc.finalize(SIG, await tokenTx({ received, payerAfter: "8500000" }));
    await reconcilePayment(deps.payments, r.payment.reference);
    expect(await payments.get(r.payment.reference)).toMatchObject({ payment_status: "requires_review", failure_code: code });
  });

  it("never confirms a transfer of the right amount into an account of the wrong token program", async () => {
    const r = await placed();
    const tx = await tokenTx({ received: "1500000", program: TOKEN_2022_PROGRAM });
    rpc.finalize(SIG, tx);
    await reconcilePayment(deps.payments, r.payment.reference);
    expect((await payments.get(r.payment.reference))?.payment_status).toBe("requires_review");
  });

  it("never confirms when the payer lost more of the token than was authorized", async () => {
    const r = await placed();
    rpc.finalize(SIG, await tokenTx({ received: "1500000", payerAfter: "5000000" }));
    await reconcilePayment(deps.payments, r.payment.reference);
    expect(await payments.get(r.payment.reference)).toMatchObject({ payment_status: "requires_review", failure_code: "verification_input_exceeds_authorized" });
  });

  it("never confirms when SOL left the payer beyond fee and rent", async () => {
    const r = await placed();
    rpc.finalize(SIG, await tokenTx({ received: "1500000", payerLamportsAfter: 1_000_000_000 }));
    await reconcilePayment(deps.payments, r.payment.reference);
    expect(await payments.get(r.payment.reference)).toMatchObject({ payment_status: "requires_review", failure_code: "verification_unexplained_sol_debit" });
  });

  it("a transfer fee token may deliver more than planned when the fee was lower, never less", async () => {
    build({ market: market({ owner: TOKEN_2022_PROGRAM, ext: [feeState(100)] }), feeSupport: true });
    await fundToken(PAYER, 10_000_000n, TOKEN_2022_PROGRAM);
    const r = ok(await send({ inputAmountBaseUnits: 1_000_000n }));
    await signedAndSent(r.payment.reference, r.transaction as string, r.requestId as string);
    const gross = r.quote?.inputAmountBaseUnits as string;
    rpc.finalize(SIG, await tokenTx({ received: "999999", program: TOKEN_2022_PROGRAM, payerAfter: String(10_000_000n - BigInt(gross)) }));
    await reconcilePayment(deps.payments, r.payment.reference);
    expect((await payments.get(r.payment.reference))?.payment_status).toBe("requires_review");
  });

  it("a transaction signature can only ever settle one payment", async () => {
    const first = await placed();
    const second = ok(await send({ inputAmountBaseUnits: 700_000n }));
    const signed = Buffer.from(second.transaction as string, "base64");
    signed.set(walletSig, 1);
    const dup = await executePayment(deps.payments, { userId: IDS.payer, reference: second.payment.reference, requestId: second.requestId as string, signedTransaction: signed.toString("base64"), idempotencyKey: key() });
    expect(dup).toMatchObject({ ok: false, status: 409, error: "signature_in_use" });
    rpc.finalize(SIG, await tokenTx({ received: "1500000" }));
    await reconcilePayment(deps.payments, first.payment.reference);
    expect((await payments.get(first.payment.reference))?.payment_status).toBe("confirmed");
    expect((await payments.get(second.payment.reference))?.payment_status).toBe("awaiting_signature");
  });

  it("a failed on chain transaction is Failed and nothing is settled", async () => {
    const r = await placed();
    const tx = await tokenTx({ received: "0" });
    (tx.meta as { err: unknown }).err = { InstructionError: [0, "Custom"] };
    rpc.finalize(SIG, tx);
    await reconcilePayment(deps.payments, r.payment.reference);
    expect((await payments.get(r.payment.reference))?.payment_status).toBe("failed");
  });

  it("native SOL: the recipient balance must grow by exactly the ordered lamports", async () => {
    const m = new MarketService({
      client: {
        tokenPools: async () => poolsResponse([pool({ address: "PoolS", mint: WRAPPED_SOL_MINT, price: "150" })], [token(WRAPPED_SOL_MINT, { symbol: "SOL", decimals: 9 })]),
        exchangeRates: async () => ({ data: { rates: {} } }) as never,
      },
      fetchMints: async () => [],
    });
    const solTx = (received: number, over: { payerAfter?: number } = {}): ParsedTx => ({
      slot: 1,
      meta: {
        err: null,
        fee: 5000,
        innerInstructions: [],
        preBalances: [5_000_000_000, 10_000_000],
        postBalances: [over.payerAfter ?? 5_000_000_000 - 5000 - received, 10_000_000 + received],
        preTokenBalances: [],
        postTokenBalances: [],
      },
      transaction: { signatures: [SIG], message: { recentBlockhash: BLOCKHASH, accountKeys: [{ pubkey: PAYER, signer: true }, { pubkey: RECIPIENT, signer: false }], instructions: [] } },
    });
    for (const [label, make, status] of [
      ["exact", () => solTx(1_000_000_000), "confirmed"],
      ["short", () => solTx(999_999_999), "requires_review"],
      ["extra debit", () => solTx(1_000_000_000, { payerAfter: 3_000_000_000 }), "requires_review"],
    ] as const) {
      build({ market: m });
      rpc.solLamports = 10_000_000_000n;
      const r = ok(await sendSol(1_000_000_000n));
      await signedAndSent(r.payment.reference, r.transaction as string, r.requestId as string);
      rpc.finalize(SIG, make());
      await reconcilePayment(deps.payments, r.payment.reference);
      expect((await payments.get(r.payment.reference))?.payment_status, label).toBe(status);
    }
  });

  async function sendSol(amount: bigint) {
    return send({ inputMint: WRAPPED_SOL_MINT, inputAmountBaseUnits: amount });
  }
});

describe("Send as is SOL: order binding with a wallet that adds guard instructions", () => {
  const solMarket = () =>
    new MarketService({
      client: {
        tokenPools: async () => poolsResponse([pool({ address: "PoolS", mint: WRAPPED_SOL_MINT, price: "150" })], [token(WRAPPED_SOL_MINT, { symbol: "SOL", decimals: 9 })]),
        exchangeRates: async () => ({ data: { rates: {} } }) as never,
      },
      fetchMints: async () => {
        throw new Error("a native SOL transfer has no mint to inspect");
      },
    });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const guard = (programId = LIGHTHOUSE_PROGRAM): DecodedInstruction => ({
    programId,
    accounts: [
      { key: PAYER, signer: true, writable: true },
      { key: addr(90), signer: false, writable: false },
    ],
    data: "0a0b",
  });
  const exec = (r: { payment: { reference: string }; requestId?: unknown }, signedTransaction: string, over: Record<string, unknown> = {}) =>
    executePayment(deps.payments, { userId: IDS.payer, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction, idempotencyKey: key(), ...over });

  beforeEach(() => {
    build({ market: solMarket() });
    rpc.solLamports = 10_000_000_000n;
    warn.mockClear();
  });

  const order = async () => ok(await send({ inputMint: WRAPPED_SOL_MINT, inputAmountBaseUnits: 1_000_000_000n }));

  it("accepts the ordered transfer with Lighthouse assertions added and broadcasts what the wallet signed", async () => {
    const r = await order();
    const signed = modifiedTx(r.transaction as string, [guard()], walletSig);
    const res = ok(await exec(r, signed));
    expect(res.payment.status).not.toBe("awaiting_signature");
    expect((await payments.get(r.payment.reference))?.transaction_signature).toBe(SIG);
    expect(rpc.sent).toContain(signed);
  });

  it("refuses a changed amount even when guard instructions are present, and says the wallet changed it", async () => {
    const r = await order();
    const other = ok(await send({ inputMint: WRAPPED_SOL_MINT, inputAmountBaseUnits: 5_000_000_000n }));
    const signed = modifiedTx(other.transaction as string, [guard()], walletSig);
    const res = await exec(r, signed);
    expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
    expect((await payments.get(r.payment.reference))?.payment_status).toBe("awaiting_signature");
    expect(rpc.sent).not.toContain(signed);
  });

  it("refuses an added instruction from a program that is not allowlisted and logs the check and program", async () => {
    const r = await order();
    const res = await exec(r, modifiedTx(r.transaction as string, [guard(addr(91))], walletSig));
    expect(res).toMatchObject({ ok: false, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
    const line = warn.mock.calls.map((c) => String(c[0])).find((l) => l.includes("execute_order_binding"));
    expect(line).toContain('"check":"message_bytes"');
    expect(line).toContain(addr(91));
    expect(line).not.toContain("0a0b");
  });

  it("refuses when the payer did not sign, with the wallet message and a signer_missing log", async () => {
    const r = await order();
    const res = await exec(r, modifiedTx(r.transaction as string, [guard()], new Uint8Array(64)));
    expect(res).toMatchObject({ ok: false, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.includes('"check":"signer_missing"'))).toBe(true);
  });

  it("a request id from another order gets the updated message and a request_id log, with no submission", async () => {
    const review = await order();
    const returnFlow = await order();
    // The mix-up: the signed transaction belongs to the return flow's order, but the review order's id is submitted.
    const signed = Buffer.from(returnFlow.transaction as string, "base64");
    signed.set(walletSig, 1);
    const res = await exec(returnFlow, signed.toString("base64"), { requestId: review.requestId });
    expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding", message: ORDER_UPDATED_MESSAGE });
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.includes('"check":"request_id"'))).toBe(true);
    expect(rpc.sent).toHaveLength(0);
  });

  it("an order and a signed transaction of a different order is refused with the wallet message", async () => {
    const review = await order();
    const returnFlow = ok(await send({ inputMint: WRAPPED_SOL_MINT, inputAmountBaseUnits: 2_000_000_000n }));
    const signed = Buffer.from(returnFlow.transaction as string, "base64");
    signed.set(walletSig, 1);
    const res = await exec(review, signed.toString("base64"));
    expect(res).toMatchObject({ ok: false, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
  });
});
