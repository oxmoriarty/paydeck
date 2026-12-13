import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { createInvoice } from "@/lib/invoices/service";
import { InvoiceStore } from "@/lib/invoices/store";
import { decimal, parseDecimal } from "@/lib/market/decimal";
import type { UsdRates } from "@/lib/market/fx";
import { MarketService } from "@/lib/market/service";
import { createGuestInvoiceOrder } from "@/lib/payments/guest-invoice";
import { invoiceReviewRows } from "@/lib/payments/invoice-review";
import { createOrder, DIRECT_ROUTER, executePayment, reconcilePayment, type PaymentDeps } from "@/lib/payments/service";
import { PaymentStore } from "@/lib/payments/store";
import { issueAddressReference } from "@/lib/payments/recipient-ref";
import { createTargetOrder, type Directory, type TargetDeps } from "@/lib/payments/targets";
import { ASSOCIATED_TOKEN_PROGRAM, deriveAta } from "@/lib/solana/ata";
import { TOKEN_2022_PROGRAM } from "@/lib/solana/mint-policy";
import { RpcError } from "@/lib/solana/rpc";
import { parseTransaction } from "@/lib/solana/transaction";
import { modifiedTx } from "../fixtures/message";
import { COMPUTE_BUDGET_PROGRAM } from "@/lib/solana/message-compare";
import { transferFeeOf } from "@/lib/solana/transfer-fee";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { addr, finalizedTx, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Decisions 2, 3, 4 and 8. Jupiter, CoinGecko and RPC are labelled doubles. Nothing here touches a network. */
const GUEST = addr(41);
const svc = { role: "service_role" } as const;
const RATES: UsdRates = { perUsd: { USD: decimal(1), NGN: decimal(1500), EUR: parseDecimal("0.9") as bigint }, fetchedAt: Date.now(), endpoint: "fixture" };
const FEE_MINT = addr(77);
const ATA_RENT = 2_039_280n;
const NET_FEE = 5_000n;
const MARGIN = 10_000n;

let db: PGlite;
let payments: PaymentStore;
let invoices: InvoiceStore;
let rpc: FakeRpc;
let getOrder: ReturnType<typeof vi.fn>;
let jupiterExecute: ReturnType<typeof vi.fn>;
let checkEligibility: ReturnType<typeof vi.fn>;
let deps: TargetDeps;
let keyN = 0;
let sigN = 0;
let walletSig = new Uint8Array(64);
let SIG = "";
const key = () => `direct-key-${++keyN}-abcdefgh`;
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  invoices = new InvoiceStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
  await as(db, svc, "insert into merchant_profiles (user_id, business_name) values ($1, 'Shop Ltd')", [IDS.recipient]);
});

const fund = async (wallet: string, amount = 10_000_000n) => {
  rpc.tokenAccounts.set(await deriveAta(wallet, TOKEN_PROGRAM, USDC), { mint: USDC, owner: wallet, amount, state: "initialized" });
};

function build(over: { market?: PaymentDeps["market"]; feeSupport?: boolean } = {}) {
  sigN += 1;
  walletSig = new Uint8Array(64).fill(sigN);
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  rpc.ataExists = true;
  getOrder = vi.fn(async () => {
    throw new Error("Jupiter must not be called");
  });
  jupiterExecute = vi.fn();
  checkEligibility = vi.fn(async () => {
    throw new Error("Token eligibility must not be consulted for USDC");
  });
  const pay: PaymentDeps = {
    store: payments,
    rpc,
    jupiter: { getOrder: getOrder as never, execute: jupiterExecute as never },
    market: over.market ?? { checkEligibility: checkEligibility as never },
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60, transferFeeSupport: over.feeSupport },
  };
  const directory: Directory = { byUsername: async () => null, byUserId: async () => ({ userId: IDS.recipient, username: "shop", displayName: null, accountType: "merchant", businessName: "Shop Ltd", wallet: RECIPIENT }) };
  deps = {
    payments: pay,
    invoices: { store: invoices, fx: { usdRates: async () => ({ ...RATES, fetchedAt: Date.now() }) }, toleranceBps: 50 },
    directory,
    secret: "test-secret-of-sufficient-length-1234",
  };
}

const invoice = async (amount = "5.00") =>
  ok(await createInvoice(deps.invoices, { merchantUserId: IDS.recipient, accountType: "merchant", description: "Order", amount, currency: "USD" })).invoice;

const payInvoice = (reference: string, over: Partial<Parameters<typeof createTargetOrder>[1]> = {}) =>
  createTargetOrder(deps, { payer: { userId: IDS.payer, wallet: PAYER }, target: { kind: "invoice", reference }, inputMint: USDC, idempotencyKey: key(), ...over });

function transferAmount(tx: string): bigint {
  // TransferChecked: instruction id 12, u64 LE amount, u8 decimals.
  const bytes = Buffer.from(tx, "base64");
  for (let i = 0; i + 10 <= bytes.length; i++) {
    if (bytes[i] === 12 && bytes[i + 9] === 6) return bytes.readBigUInt64LE(i + 1);
  }
  throw new Error("no TransferChecked");
}

describe("decision 2: signed in USDC payments are direct transfers", () => {
  beforeEach(async () => {
    build();
    await fund(PAYER);
  });

  it("an invoice sends the FULL invoice USDC amount, not the 99.5 percent minimum, with no Jupiter and no token checks", async () => {
    const inv = await invoice("5.00");
    expect(inv.minimum_settlement_usdc_base_units).toBe("4975000");
    const r = ok(await payInvoice(inv.reference));
    expect(getOrder).not.toHaveBeenCalled();
    expect(checkEligibility).not.toHaveBeenCalled();
    expect(r.payment.inputAmountBaseUnits).toBe("5000000");
    expect(transferAmount(r.transaction as string)).toBe(5_000_000n);
    expect(r.requirement).toMatchObject({ targetUsdcBaseUnits: "5000000", minimumUsdcBaseUnits: "4975000", expectedUsdcBaseUnits: "5000000", worstCaseMeetsMinimum: true });
    expect(r.quote).toMatchObject({ direct: true, router: DIRECT_ROUTER, inputAmountBaseUnits: "5000000" });
    const row = await payments.get(r.payment.reference);
    expect(row).toMatchObject({
      payer_user_id: IDS.payer,
      payer_wallet_address: PAYER,
      recipient_wallet_address: RECIPIENT,
      jupiter_router: DIRECT_ROUTER,
      input_mint: USDC,
      output_mint: USDC,
      invoice_id: inv.id,
      payment_status: "awaiting_signature",
      required_target_usdc_base_units: expect.anything(),
      required_minimum_usdc_base_units: expect.anything(),
    });
    const cols = row as unknown as Record<string, unknown>;
    expect(Number(cols.required_target_usdc_base_units)).toBe(5_000_000);
    expect(Number(cols.required_minimum_usdc_base_units)).toBe(4_975_000);
    expect(parseTransaction(r.transaction as string).accountKeys[0]).toBe(PAYER);
  });

  it("a tampered client amount is ignored for an invoice", async () => {
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference, { inputAmountBaseUnits: 1n }));
    expect(transferAmount(r.transaction as string)).toBe(5_000_000n);
  });

  it("a normal payment sends the amount the payer entered", async () => {
    const r = ok(
      await createOrder(deps.payments, {
        payer: { userId: IDS.payer, wallet: PAYER },
        recipient: { userId: IDS.recipient, wallet: RECIPIENT },
        inputMint: USDC,
        inputAmountBaseUnits: 1_234_567n,
        idempotencyKey: key(),
      }),
    );
    expect(transferAmount(r.transaction as string)).toBe(1_234_567n);
    expect(r.requirement).toBeUndefined();
    expect(getOrder).not.toHaveBeenCalled();
    expect(checkEligibility).not.toHaveBeenCalled();
  });

  it("refuses when the payer does not hold enough USDC", async () => {
    await fund(PAYER, 4_999_999n);
    const inv = await invoice("5.00");
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, status: 422, error: "insufficient_usdc" });
  });

  it("is still settled only after independent verification of the finalized transaction", async () => {
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    const signed = Buffer.from(r.transaction as string, "base64");
    signed.set(walletSig, 1);
    const res = ok(
      await executePayment(deps.payments, { userId: IDS.payer, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: signed.toString("base64"), idempotencyKey: key() }),
    );
    expect(jupiterExecute).not.toHaveBeenCalled();
    expect(rpc.sent).toHaveLength(1);
    // Broadcast alone is not payment: nothing is finalized yet.
    expect(res.payment.status).not.toBe("confirmed");
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("processing");
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: PAYER, recipient: RECIPIENT, inputMint: USDC, inputBefore: "10000000", inputAfter: "5000000", usdcAfter: "5000000" }));
    const done = ok(await reconcilePayment(deps.payments, r.payment.reference));
    expect(done.payment.status).toBe("confirmed");
    expect((await invoices.getInvoice(inv.reference))?.status).toBe("paid");
  });

  it("a transaction that did not deliver the USDC is never marked Paid", async () => {
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    const signed = Buffer.from(r.transaction as string, "base64");
    signed.set(walletSig, 1);
    ok(await executePayment(deps.payments, { userId: IDS.payer, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: signed.toString("base64"), idempotencyKey: key() }));
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, payer: PAYER, recipient: RECIPIENT, inputMint: USDC, inputBefore: "10000000", inputAfter: "10000000", usdcBefore: "0", usdcAfter: "0" }));
    await reconcilePayment(deps.payments, r.payment.reference);
    expect((await invoices.getInvoice(inv.reference))?.status).not.toBe("paid");
  });
});

describe("decision 8: SOL for network fees before Sign (guest and signed in USDC payers)", () => {
  beforeEach(async () => {
    build();
    await fund(PAYER);
    await fund(GUEST);
  });

  const need = (lamports: bigint) => {
    const micro = (lamports + 999n) / 1000n;
    return `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "")}`;
  };

  it("blocks a signed in payer who cannot pay the network fee, with the exact message", async () => {
    rpc.solLamports = NET_FEE + MARGIN - 1n;
    const inv = await invoice();
    const r = await payInvoice(inv.reference);
    expect(r).toMatchObject({ ok: false, status: 422, error: "insufficient_sol" });
    expect((r as { message: string }).message).toBe(`You need about ${need(NET_FEE + MARGIN)} SOL for network fees. Add SOL to your wallet and try again.`);
  });

  it("blocks a guest the same way", async () => {
    rpc.solLamports = 0n;
    const inv = await invoice();
    const r = await createGuestInvoiceOrder(deps, { invoiceReference: inv.reference, payerWallet: GUEST, idempotencyKey: key() });
    expect(r).toMatchObject({ ok: false, status: 422, error: "insufficient_sol", message: "You need about 0.000015 SOL for network fees. Add SOL to your wallet and try again." });
  });

  it("adds the rent for the merchant's USDC account when it does not exist, read from RPC", async () => {
    rpc.ataExists = false;
    const spy = vi.fn(async () => ATA_RENT + 1_000n);
    rpc.getMinimumBalanceForRentExemption = spy;
    rpc.solLamports = NET_FEE + ATA_RENT + 1_000n + MARGIN - 1n;
    const inv = await invoice();
    const short = await payInvoice(inv.reference);
    expect(spy).toHaveBeenCalledWith(165);
    expect(short).toMatchObject({ ok: false, error: "insufficient_sol", message: `You need about ${need(NET_FEE + ATA_RENT + 1_000n + MARGIN)} SOL for network fees. Add SOL to your wallet and try again.` });
    rpc.solLamports += 1n;
    const r = ok(await payInvoice(inv.reference));
    expect(r.quote?.ata).toMatchObject({ recipientUsdcAccountExists: false, rentLamports: (ATA_RENT + 1_000n).toString(), senderPays: true });
    expect(r.quote?.solCheck).toMatchObject({ requiredLamports: (NET_FEE + ATA_RENT + 1_000n + MARGIN).toString() });
  });

  it("an existing account needs no rent and exactly the fee plus margin is enough", async () => {
    rpc.solLamports = NET_FEE + MARGIN;
    const inv = await invoice();
    const r = ok(await payInvoice(inv.reference));
    expect(r.quote?.ata).toMatchObject({ recipientUsdcAccountExists: true, rentLamports: "0" });
    expect(r.quote?.network).toMatchObject({ signatureFeeLamports: 5000, paidBySender: true });
  });

  it("shows the network fee and the account rent as separate review rows", async () => {
    rpc.ataExists = false;
    const inv = await invoice();
    const r = ok(await payInvoice(inv.reference));
    const rows = Object.fromEntries(invoiceReviewRows(r.quote!, { inputSymbol: "USDC", usdcMint: USDC })!.map((x) => [x.key, x.value]));
    expect(rows.network_fee).toBe("0.000005 SOL");
    expect(rows.ata_rent).toBe("0.00203928 SOL paid by you");
    expect(rows.you_send).toBe("5 USDC");
    expect(rows).not.toHaveProperty("slippage");
    expect(rows).not.toHaveProperty("price_impact");
  });

  it("uses the fee the RPC reports for the exact message", async () => {
    rpc.feeLamports = 12_345n;
    const inv = await invoice();
    const r = ok(await payInvoice(inv.reference));
    expect(r.quote?.network.signatureFeeLamports).toBe(12_345);
  });

  it("fails closed when the SOL balance or the fee cannot be read", async () => {
    const inv = await invoice();
    rpc.down = true;
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, status: 503, error: "chain_unavailable" });
    rpc.down = false;
    rpc.feeLamports = null;
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, status: 503, error: "chain_unavailable" });
    rpc.feeLamports = 5_000n;
    rpc.getBalance = async () => {
      throw new RpcError("malformed");
    };
    expect(await payInvoice(inv.reference)).toMatchObject({ ok: false, status: 503, error: "chain_unavailable" });
  });

  it("a guest invoice pays the full invoice amount and gets the fee rows", async () => {
    const inv = await invoice();
    const r = ok(await createGuestInvoiceOrder(deps, { invoiceReference: inv.reference, payerWallet: GUEST, idempotencyKey: key() }));
    expect(r.amountUsdcBaseUnits).toBe("5000000");
    expect(transferAmount(r.transaction as string)).toBe(5_000_000n);
    expect(r.quote).toMatchObject({ direct: true, network: { signatureFeeLamports: 5000 } });
  });
});

describe("decisions 3 and 4 through the payment service: swap sizing and Token-2022 fee tokens", () => {
  const feeState = (older = { epoch: 0, bps: 100, max: "1000000000" }, newer = { epoch: 0, bps: 100, max: "1000000000" }) => ({
    extension: "transferFeeConfig",
    state: {
      olderTransferFee: { epoch: older.epoch, transferFeeBasisPoints: older.bps, maximumFee: older.max },
      newerTransferFee: { epoch: newer.epoch, transferFeeBasisPoints: newer.bps, maximumFee: newer.max },
    },
  });
  const feeMarket = (ext: unknown[] | undefined, owner = TOKEN_2022_PROGRAM, feeSupportOnMarket = true) =>
    new MarketService({
      client: {
        tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: FEE_MINT, price: "50" })], [token(FEE_MINT)]),
        exchangeRates: async () => ({ data: { rates: {} } }) as never,
      },
      fetchMints: async (mints) => mints.map(() => mintAccount(owner, ext as never)),
      transferFeeSupport: feeSupportOnMarket,
    });
  /** The route delivers 50 USDC base units per 1000 input base units, with the given slippage. */
  const route = (slippageBps: number) => async (p: { inputMint: string; amount: string; taker?: string; receiver?: string }) => {
    const out = (BigInt(p.amount) * 50n) / 1000n;
    const o = await orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, recipient: p.receiver });
    return { ...o, outAmount: out.toString(), otherAmountThreshold: (out - (out * BigInt(slippageBps) + 9_999n) / 10_000n).toString(), slippageBps };
  };
  const setup = (ext: unknown[] | undefined, over: { feeSupport?: boolean; slippage?: number; marketSupport?: boolean; owner?: string } = {}) => {
    build({ market: feeMarket(ext, over.owner, over.marketSupport ?? true), feeSupport: over.feeSupport });
    getOrder.mockImplementation(route(over.slippage ?? 0) as never);
    deps.payments.balanceOf = async () => ({ spendable: 10n ** 12n, frozen: 0n });
  };
  const pay = (reference: string) => payInvoice(reference, { inputMint: FEE_MINT });

  it("swap sizing: the worst case within the slippage limit still reaches the invoice minimum, the surplus goes to the merchant", async () => {
    setup(undefined, { slippage: 300 });
    const inv = await invoice("5.00");
    const min = BigInt(inv.minimum_settlement_usdc_base_units);
    const r = ok(await pay(inv.reference));
    const q = r.quote!;
    expect(BigInt(q.minimumOutputUsdcBaseUnits as string)).toBeGreaterThanOrEqual(min);
    expect(BigInt(q.invoice!.worstCaseUsdcBaseUnits)).toBeGreaterThanOrEqual(min);
    expect(BigInt(q.expectedOutputUsdcBaseUnits)).toBeGreaterThan(min);
    expect(r.requirement?.worstCaseMeetsMinimum).toBe(true);
    // The input is larger than the slippage free estimate by about the slippage, not by a fixed percentage.
    expect(BigInt(q.inputAmountBaseUnits)).toBeGreaterThan((min * 1000n) / 50n);
    const rows = Object.fromEntries(invoiceReviewRows(q, { inputSymbol: "TKN", usdcMint: USDC })!.map((x) => [x.key, x.value]));
    expect(rows.worst_case).toMatch(/USDC$/);
  });

  it("swap sizing: an order with no worst case information is refused, not warned about", async () => {
    setup(undefined);
    getOrder.mockImplementation((async (p: { inputMint: string; amount: string; taker?: string; receiver?: string }) => {
      const o = await orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, recipient: p.receiver });
      return { ...o, outAmount: ((BigInt(p.amount) * 50n) / 1000n).toString(), otherAmountThreshold: undefined, slippageBps: undefined };
    }) as never);
    const inv = await invoice("5.00");
    expect(await pay(inv.reference)).toMatchObject({ ok: false, status: 422, error: "quote_unprotected" });
  });

  it("flag OFF: a fee token is rejected as unsupported, in the market gate and in the payment service", async () => {
    setup([feeState()], { feeSupport: false, marketSupport: false });
    const inv = await invoice("5.00");
    const r = await pay(inv.reference);
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect((r as { reasons: { code: string }[] }).reasons.map((x) => x.code)).toContain("EXT_TRANSFER_FEE");
    expect(getOrder).not.toHaveBeenCalled();
    // The payment service refuses on its own even if a market layer let the token through.
    setup([feeState()], { feeSupport: false, marketSupport: true });
    const r2 = await pay((await invoice("5.00")).reference);
    expect(r2).toMatchObject({ ok: false, error: "token_ineligible" });
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("flag ON: the fee is added on top for an invoice, shown on its own row, and the worst case still reaches the minimum", async () => {
    setup([feeState()], { feeSupport: true, slippage: 100 });
    const inv = await invoice("5.00");
    const min = BigInt(inv.minimum_settlement_usdc_base_units);
    const r = ok(await pay(inv.reference));
    const sent = BigInt(r.payment.inputAmountBaseUnits as string);
    const fee = transferFeeOf(sent, { bps: 100, maximumFee: 1_000_000_000n });
    expect(r.quote?.tokenTransferFee).toMatchObject({ amountBaseUnits: fee.toString(), bps: 100, intendedNetBaseUnits: (sent - fee).toString() });
    expect(BigInt(r.quote!.invoice!.worstCaseUsdcBaseUnits)).toBeGreaterThanOrEqual(min);
    const rows = invoiceReviewRows(r.quote!, { inputSymbol: "TKN", usdcMint: USDC })!;
    const feeRow = rows.find((x) => x.key === "token_transfer_fee");
    expect(feeRow?.label).toBe("Token transfer fee (charged by the token)");
    expect(rows.map((x) => x.key)).toContain("amount_after_token_fee");
    // Jupiter's quote is not assumed to include or exclude the fee: the swap output is scaled down by the fee.
    expect(sent).toBeGreaterThan((min * 1000n) / 50n);
  });

  it("flag ON: a normal payment adds the fee on top so the entered amount reaches the swap", async () => {
    setup([feeState({ epoch: 0, bps: 100, max: "1000000000" }, { epoch: 0, bps: 100, max: "1000000000" })], { feeSupport: true });
    const entered = 1_000_000n;
    const r = ok(
      await createOrder(deps.payments, {
        payer: { userId: IDS.payer, wallet: PAYER },
        recipient: { userId: IDS.recipient, wallet: RECIPIENT },
        inputMint: FEE_MINT,
        inputAmountBaseUnits: entered,
        idempotencyKey: key(),
      }),
    );
    const sent = BigInt(r.payment.inputAmountBaseUnits as string);
    expect(sent).toBeGreaterThan(entered);
    expect(sent - transferFeeOf(sent, { bps: 100, maximumFee: 10n ** 9n })).toBeGreaterThanOrEqual(entered);
    expect(sent - 1n - transferFeeOf(sent - 1n, { bps: 100, maximumFee: 10n ** 9n })).toBeLessThan(entered);
    expect(r.quote?.tokenTransferFee?.intendedNetBaseUnits).toBe(entered.toString());
    expect(getOrder.mock.calls[0][0]).toMatchObject({ amount: sent.toString() });
  });

  it("flag ON: a fee token needs more than the wallet holds once the fee is added", async () => {
    setup([feeState()], { feeSupport: true });
    deps.payments.balanceOf = async () => ({ spendable: 1_000_000n, frozen: 0n });
    const r = await createOrder(deps.payments, {
      payer: { userId: IDS.payer, wallet: PAYER },
      recipient: { userId: IDS.recipient, wallet: RECIPIENT },
      inputMint: FEE_MINT,
      inputAmountBaseUnits: 1_000_000n,
      idempotencyKey: key(),
    });
    expect(r).toMatchObject({ ok: false, error: "token_ineligible" });
    expect((r as { reasons: { code: string }[] }).reasons[0].code).toBe("INSUFFICIENT_BALANCE");
  });

  it("flag ON: the higher of the old and new fee applies right before an epoch change", async () => {
    setup([feeState({ epoch: 0, bps: 100, max: "1000000000" }, { epoch: 701, bps: 500, max: "1000000000" })], { feeSupport: true });
    rpc.epoch = 700n;
    const r = ok(await createOrder(deps.payments, { payer: { userId: IDS.payer, wallet: PAYER }, recipient: { userId: IDS.recipient, wallet: RECIPIENT }, inputMint: FEE_MINT, inputAmountBaseUnits: 1_000_000n, idempotencyKey: key() }));
    expect(r.quote?.tokenTransferFee?.bps).toBe(500);
    setup([feeState({ epoch: 0, bps: 100, max: "1000000000" }, { epoch: 705, bps: 500, max: "1000000000" })], { feeSupport: true });
    rpc.epoch = 700n;
    const r2 = ok(await createOrder(deps.payments, { payer: { userId: IDS.payer, wallet: PAYER }, recipient: { userId: IDS.recipient, wallet: RECIPIENT }, inputMint: FEE_MINT, inputAmountBaseUnits: 1_000_000n, idempotencyKey: key() }));
    expect(r2.quote?.tokenTransferFee?.bps).toBe(100);
  });

  it("flag ON: an RPC failure reading the epoch makes the token ineligible, never standard", async () => {
    setup([feeState()], { feeSupport: true });
    rpc.getEpoch = async () => {
      throw new RpcError("unavailable");
    };
    const r = await createOrder(deps.payments, { payer: { userId: IDS.payer, wallet: PAYER }, recipient: { userId: IDS.recipient, wallet: RECIPIENT }, inputMint: FEE_MINT, inputAmountBaseUnits: 1_000_000n, idempotencyKey: key() });
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect((r as { reasons: { code: string }[] }).reasons[0].code).toBe("EXT_TRANSFER_FEE");
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("flag ON: an unreadable fee schedule makes the token ineligible", async () => {
    setup([{ extension: "transferFeeConfig", state: { olderTransferFee: { transferFeeBasisPoints: "x" } } }], { feeSupport: true });
    const r = await createOrder(deps.payments, { payer: { userId: IDS.payer, wallet: PAYER }, recipient: { userId: IDS.recipient, wallet: RECIPIENT }, inputMint: FEE_MINT, inputAmountBaseUnits: 1_000_000n, idempotencyKey: key() });
    expect(r).toMatchObject({ ok: false, error: "token_ineligible" });
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("a standard Token program mint has no fee step and never reads the epoch", async () => {
    setup(undefined, { owner: TOKEN_PROGRAM, feeSupport: true });
    const epoch = vi.fn(async () => 1n);
    rpc.getEpoch = epoch;
    const inv = await invoice("5.00");
    const r = ok(await pay(inv.reference));
    expect(epoch).not.toHaveBeenCalled();
    expect(r.quote?.tokenTransferFee).toBeUndefined();
  });

  it("a mint whose owner is neither token program is ineligible", async () => {
    setup(undefined, { owner: "SomeOtherProgram1111111111111111111111111111", feeSupport: true });
    const inv = await invoice("5.00");
    expect(await pay(inv.reference)).toMatchObject({ ok: false, error: "token_ineligible" });
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("revalidates the worst case before /execute", async () => {
    setup(undefined, { slippage: 100 });
    const inv = await invoice("5.00");
    const r = ok(await pay(inv.reference));
    await as(db, svc, "update payments set quote = quote #- '{invoice,worstCaseUsdcBaseUnits}' where reference = $1", [r.payment.reference]);
    const res = await executePayment(deps.payments, { userId: IDS.payer, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: r.transaction as string, idempotencyKey: key() });
    expect(res).toMatchObject({ ok: false, status: 409, error: "order_insufficient" });
    expect(jupiterExecute).not.toHaveBeenCalled();
  });
});

describe("direct transfers with wallet added ComputeBudget (D-46), authenticated and guest invoices", () => {
  const limit: { programId: string; accounts: never[]; data: string } = { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: `02${Buffer.from(new Uint32Array([200_000]).buffer).toString("hex")}` };
  const price = (n: bigint) => ({ programId: COMPUTE_BUDGET_PROGRAM, accounts: [] as never[], data: `03${Buffer.from(new BigUint64Array([n]).buffer).toString("hex")}` });
  const warnings = () => {
    const lines: Record<string, unknown>[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((l: unknown) => {
      try {
        lines.push(JSON.parse(String(l)));
      } catch {
        // ignore
      }
    });
    return { lines, restore: () => spy.mockRestore() };
  };

  beforeEach(async () => {
    build();
    await fund(PAYER);
    await fund(GUEST);
  });

  it("an authenticated invoice payment with a wallet added limit and price is sent as signed through RPC", async () => {
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    const signed = modifiedTx(r.transaction as string, [limit, price(100_000n)], walletSig, { first: true });
    const res = ok(await executePayment(deps.payments, { userId: IDS.payer, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: signed, idempotencyKey: key() }));
    expect(res.payment.status).not.toBe("failed");
    expect(rpc.sent).toEqual([signed]);
    expect(jupiterExecute).not.toHaveBeenCalled();
  });

  it("refuses an excessive priority fee, sends nothing, logs the rule and the guest flow, and a retry of the same order is not a second payment", async () => {
    const inv = await invoice("5.00");
    const r = ok(await createGuestInvoiceOrder(deps, { invoiceReference: inv.reference, payerWallet: GUEST, idempotencyKey: key() }));
    const signed = modifiedTx(r.transaction as string, [limit, price(1_000_000_000_000n)], walletSig, { first: true });
    const cap = warnings();
    try {
      const res = await executePayment(deps.payments, { userId: null, guestWallet: GUEST, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: signed, idempotencyKey: key(), walletName: "Solflare", walletPlatform: "deeplink" });
      expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding" });
      expect((res as { message: string }).message).toContain("Nothing was charged");
      expect(cap.lines.find((l) => l.event === "wallet_signing_refused")).toMatchObject({ wallet: "Solflare", platform: "deeplink", flow: "guest-invoice-direct", rule: "compute_budget_cap" });
    } finally {
      cap.restore();
    }
    expect(rpc.sent).toHaveLength(0);
    // The order is still waiting for a signature: the payer can sign the same order again.
    const again = ok(await executePayment(deps.payments, { userId: null, guestWallet: GUEST, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: modifiedTx(r.transaction as string, [limit], walletSig, { first: true }), idempotencyKey: key() }));
    expect(again.payment.status).not.toBe("failed");
    expect(rpc.sent).toHaveLength(1);
  });

  it("refuses a changed amount even with an allowed budget instruction", async () => {
    const inv = await invoice("5.00");
    const r = ok(await payInvoice(inv.reference));
    const bytes = Buffer.from(r.transaction as string, "base64");
    for (let i = 0; i + 10 <= bytes.length; i++) {
      if (bytes[i] === 12 && bytes[i + 9] === 6) {
        bytes.writeBigUInt64LE(1n, i + 1);
        break;
      }
    }
    const signed = modifiedTx(bytes.toString("base64"), [limit], walletSig, { first: true });
    const res = await executePayment(deps.payments, { userId: IDS.payer, reference: r.payment.reference, requestId: r.requestId as string, signedTransaction: signed, idempotencyKey: key() });
    expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding" });
    expect(rpc.sent).toHaveLength(0);
  });
});

// Keep the unused import honest: WSOL is the fixture default mint for swap tests elsewhere.
void WSOL;

describe("address recipients (Normal Pay, direct USDC)", () => {
  const ADDRESS = addr(55);
  const payAddress = (address = ADDRESS, over: Partial<Parameters<typeof createTargetOrder>[1]> = {}) =>
    createTargetOrder(
      { ...deps, addressChain: { getAccountOwnerInfo: async () => null } },
      { payer: { userId: IDS.payer, wallet: PAYER }, target: { kind: "address", reference: issueAddressReference(deps.secret, address, Date.now()) }, inputMint: USDC, inputAmountBaseUnits: 2_500_000n, idempotencyKey: key(), ...over },
    );

  beforeEach(async () => {
    build();
    await fund(PAYER);
  });

  it("sends to the ATA derived from the supplied address, funds a missing ATA idempotently from the payer, and shows the rent", async () => {
    rpc.ataExists = false;
    const r = ok(await payAddress());
    const keys = parseTransaction(r.transaction as string).accountKeys;
    expect(keys[0]).toBe(PAYER);
    expect(keys).toContain(ADDRESS);
    expect(keys).toContain(await deriveAta(ADDRESS, TOKEN_PROGRAM, USDC));
    expect(keys).toContain(ASSOCIATED_TOKEN_PROGRAM);
    expect(transferAmount(r.transaction as string)).toBe(2_500_000n);
    expect(r.quote?.ata).toMatchObject({ recipientUsdcAccountExists: false, rentLamports: ATA_RENT.toString(), senderPays: true });
    const row = await payments.get(r.payment.reference);
    expect(row).toMatchObject({ recipient_wallet_address: ADDRESS, recipient_user_id: null, payer_user_id: IDS.payer, jupiter_router: DIRECT_ROUTER });
  });

  it("builds no create-account instruction and no rent when the ATA exists", async () => {
    rpc.ataExists = true;
    const r = ok(await payAddress());
    expect(parseTransaction(r.transaction as string).accountKeys).not.toContain(ASSOCIATED_TOKEN_PROGRAM);
    expect(r.quote?.ata).toMatchObject({ recipientUsdcAccountExists: true, rentLamports: "0" });
  });

  it("links the payment to the Paydeck account that owns the address", async () => {
    const owned: Directory = { ...deps.directory, byWallet: async (a) => (a === ADDRESS ? { userId: IDS.recipient, username: "shop", displayName: null, accountType: "merchant", businessName: "Shop Ltd", wallet: ADDRESS } : null) };
    const r = ok(await createTargetOrder({ ...deps, directory: owned, addressChain: { getAccountOwnerInfo: async () => null } }, { payer: { userId: IDS.payer, wallet: PAYER }, target: { kind: "address", reference: issueAddressReference(deps.secret, ADDRESS, Date.now()) }, inputMint: USDC, inputAmountBaseUnits: 1_000_000n, idempotencyKey: key() }));
    expect(await payments.get(r.payment.reference)).toMatchObject({ recipient_wallet_address: ADDRESS, recipient_user_id: IDS.recipient });
  });

  it("refuses the payer's own wallet and an unreadable chain", async () => {
    expect(await payAddress(PAYER)).toMatchObject({ ok: false, error: "self_payment" });
    const down = await createTargetOrder(
      { ...deps, addressChain: { getAccountOwnerInfo: async () => { throw new RpcError("unavailable"); } } },
      { payer: { userId: IDS.payer, wallet: PAYER }, target: { kind: "address", reference: issueAddressReference(deps.secret, ADDRESS, Date.now()) }, inputMint: USDC, inputAmountBaseUnits: 1n, idempotencyKey: key() },
    );
    expect(down).toMatchObject({ ok: false, status: 503 });
  });

  it("verification is bound to the exact address: funds that reached another wallet never settle the payment", async () => {
    rpc.ataExists = true;
    const r = ok(await payAddress());
    const row = await payments.get(r.payment.reference);
    expect(row?.recipient_wallet_address).toBe(ADDRESS);
    const other = addr(56);
    const tx = await finalizedTx({ signature: SIG, recipient: other, payer: PAYER, inputMint: USDC });
    const { analyzeFinalizedTransaction } = await import("@/lib/solana/verify-payment");
    const res = await analyzeFinalizedTransaction(tx, { signature: SIG, payerWallet: PAYER, recipientWallet: ADDRESS, usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, inputMint: USDC, inputAmountBaseUnits: 2_500_000n, recentBlockhash: null });
    expect(res).toMatchObject({ kind: "mismatch" });
  });
});
