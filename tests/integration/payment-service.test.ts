import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { JupiterError, type ExecuteOutcome } from "@/lib/jupiter/client";
import { MarketService } from "@/lib/market/service";
import { createOrder, executePayment, ORDER_UPDATED_MESSAGE, reconcilePayment, reconcileStale, WALLET_CHANGED_MESSAGE, type PaymentDeps } from "@/lib/payments/service";
import { LIGHTHOUSE_PROGRAM } from "@/lib/solana/message-compare";
import { compileV0, modifiedTx, txOf, type V0Spec } from "../fixtures/message";
import { deriveAta } from "@/lib/solana/ata";
import { clearJupiterzNotes } from "@/lib/payments/route-exclusions";
import { WALLET_CHECKS_ROUTE_MESSAGE } from "@/lib/payments/service";
import { RpcError } from "@/lib/solana/rpc";
import { PaymentStore } from "@/lib/payments/store";
import { parseTransaction } from "@/lib/solana/transaction";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { addr, BLOCKHASH, buildTx, finalizedTx, GAS_PAYER, PAYER, RECIPIENT, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

let db: PGlite;
let store: PaymentStore;
let rpc: FakeRpc;
let order: ReturnType<typeof vi.fn>;
let execute: ReturnType<typeof vi.fn>;
let deps: PaymentDeps;
let keyN = 0;
const key = () => `idem-key-${++keyN}-abcdefgh`;

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

function market(over: { liquidity?: string } = {}) {
  return new MarketService({
    client: {
      tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL, reserve: over.liquidity })], [token(WSOL)]),
      exchangeRates: async () => ({ data: { rates: {} } }) as never,
    },
    fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
  });
}

beforeAll(async () => {
  db = await createDb();
  store = new PaymentStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
});

function fresh(marketSvc: MarketService = market()) {
  sigCounter += 1;
  walletSig = new Uint8Array(64).fill(sigCounter);
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  order = vi.fn(async (p: { inputMint: string; amount: string; taker?: string }) => orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker }));
  execute = vi.fn();
  deps = {
    store,
    rpc,
    jupiter: { getOrder: order as never, execute: execute as never },
    market: marketSvc,
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
  };
}

const orderInput = (over: Partial<Parameters<typeof createOrder>[1]> = {}) => ({
  payer: { userId: IDS.payer, wallet: PAYER },
  recipient: { userId: IDS.recipient, wallet: RECIPIENT },
  inputMint: WSOL,
  inputAmountBaseUnits: 100_000_000n,
  idempotencyKey: key(),
  ...over,
});

/** Simulates the wallet: fills the payer's signature slot of the ordered transaction. */
function sign(tx: string, sig: Uint8Array, slot = 0): string {
  const bytes = Buffer.from(tx, "base64");
  bytes.set(sig, 1 + 64 * slot);
  return bytes.toString("base64");
}
// A new signature per test: signatures are unique across payments in the shared test database.
let sigCounter = 0;
let walletSig = new Uint8Array(64);
let SIG = "";

async function placed(over: Partial<Parameters<typeof createOrder>[1]> = {}) {
  const r = ok(await createOrder(deps, orderInput(over)));
  return { ref: r.payment.reference, tx: r.transaction as string, requestId: r.requestId as string, result: r };
}

const execInput = (p: { ref: string; tx: string; requestId: string }, over: Record<string, unknown> = {}) => ({
  userId: IDS.payer,
  reference: p.ref,
  requestId: p.requestId,
  signedTransaction: sign(p.tx, walletSig),
  idempotencyKey: key(),
  ...over,
});

const success = (signature = SIG): ExecuteOutcome => ({ kind: "success", response: { status: "Success", code: 0, signature, totalOutputAmount: "5000000" } });

describe("createOrder", () => {
  it("resolves receiver and taker server side, returns a fee breakdown and stores an awaiting_signature payment", async () => {
    fresh();
    const p = await placed();
    expect(order).toHaveBeenCalledWith({ inputMint: WSOL, outputMint: USDC, amount: "100000000", taker: PAYER, receiver: RECIPIENT });
    expect(p.result.payment).toMatchObject({ status: "awaiting_signature", verification: "unverified", receivedUsdcBaseUnits: null });
    expect(p.result.quote?.ata).toMatchObject({ recipientUsdcAccountExists: false, rentLamports: "2039280" });
    const row = await store.get(p.ref);
    expect(row).toMatchObject({ recipient_wallet_address: RECIPIENT, payer_wallet_address: PAYER, output_mint: USDC, jupiter_router: "metis" });
  });

  it("accepts a Unix seconds expireAt string and caps the payment expiry by it", async () => {
    fresh();
    const exp = Math.floor(Date.now() / 1000) + 20;
    order.mockImplementation(async (p: { inputMint: string; amount: string; taker?: string }) =>
      orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, router: "jupiterz", expireAt: String(exp) }),
    );
    const r = ok(await createOrder(deps, orderInput()));
    expect(Date.parse(r.payment.orderExpiresAt as string)).toBe(exp * 1000);
  });

  it("requotes when the quote is already past its expireAt, then gives up with an expiry message", async () => {
    fresh();
    const past = String(Math.floor(Date.now() / 1000) - 10);
    let calls = 0;
    order.mockImplementation(async (p: { inputMint: string; amount: string; taker?: string }) =>
      orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, router: "jupiterz", ...(++calls === 1 ? { expireAt: past } : {}) }),
    );
    ok(await createOrder(deps, orderInput()));
    expect(calls).toBe(2);
    fresh();
    order.mockImplementation(async (p: { inputMint: string; amount: string; taker?: string }) =>
      orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, router: "jupiterz", expireAt: past }),
    );
    const r = await createOrder(deps, orderInput());
    expect(r).toMatchObject({ ok: false, error: "order_quote_expired" });
    expect(order).toHaveBeenCalledTimes(3);
  });

  it("replays the same idempotency key without calling Jupiter again", async () => {
    fresh();
    const input = orderInput();
    const a = ok(await createOrder(deps, input));
    const b = ok(await createOrder(deps, input));
    expect(b.replayed).toBe(true);
    expect(b.payment.reference).toBe(a.payment.reference);
    expect(b.transaction).toBe(a.transaction);
    expect(order).toHaveBeenCalledTimes(1);
  });

  it("rejects a reused key with different parameters", async () => {
    fresh();
    const input = orderInput();
    ok(await createOrder(deps, input));
    const r = await createOrder(deps, { ...input, inputAmountBaseUnits: 5n });
    expect(r).toMatchObject({ ok: false, status: 422, error: "idempotency_conflict" });
  });

  it("rejects self payment before any provider call", async () => {
    fresh();
    expect(await createOrder(deps, orderInput({ recipient: { userId: IDS.payer, wallet: PAYER } }))).toMatchObject({ ok: false, error: "self_payment" });
    expect(order).not.toHaveBeenCalled();
  });

  it("rejects an ineligible token without asking Jupiter for a transaction", async () => {
    fresh(market({ liquidity: "10" }));
    const r = await createOrder(deps, orderInput());
    expect(r).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect(order).not.toHaveBeenCalled();
  });

  it("rechecks the payer's spendable balance server side before asking Jupiter for an order", async () => {
    fresh();
    deps.balanceOf = async () => ({ spendable: 99_999_999n, frozen: 0n });
    const short = await createOrder(deps, orderInput());
    expect(short).toMatchObject({ ok: false, status: 422, error: "token_ineligible" });
    expect(JSON.stringify(short)).toContain("INSUFFICIENT_BALANCE");
    expect(order).not.toHaveBeenCalled();
    deps.balanceOf = async () => ({ spendable: 100_000_000n, frozen: 0n });
    ok(await createOrder(deps, orderInput()));
  });

  it("releases the key when Jupiter fails so the client can retry with it", async () => {
    fresh();
    const input = orderInput();
    order.mockRejectedValueOnce(new JupiterError("rate_limited", 429));
    expect(await createOrder(deps, input)).toMatchObject({ ok: false, status: 503, error: "busy" });
    ok(await createOrder(deps, input));
  });

  it("rejects an order that does not match the request, and one whose price impact is too high", async () => {
    fresh();
    order.mockResolvedValueOnce(await orderFixture({ outputMint: addr(70) }));
    expect(await createOrder(deps, orderInput())).toMatchObject({ ok: false, error: "order_order_mismatch" });
    order.mockResolvedValueOnce(await orderFixture({ priceImpact: -3 }));
    const r = await createOrder(deps, orderInput());
    expect(r).toMatchObject({ ok: false, error: "token_ineligible" });
  });

  it("fails closed when the chain is unavailable", async () => {
    fresh();
    rpc.down = true;
    expect(await createOrder(deps, orderInput())).toMatchObject({ ok: false, status: 503, error: "chain_unavailable" });
  });
});

describe("executePayment and independent verification", () => {
  it("settles only after a finalized, matching on-chain transaction (happy path)", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce(success());
    const input = execInput(p);
    const r = ok(await executePayment(deps, input));
    // Jupiter said Success, but nothing is finalized on chain yet.
    expect(r.payment.status).toBe("confirming");
    expect(r.payment.verification).toBe("unverified");
    expect(r.payment.receivedUsdcBaseUnits).toBeNull();
    expect(execute).toHaveBeenCalledWith({ signedTransaction: input.signedTransaction, requestId: p.requestId });

    // Seen at confirmed only: still not final.
    rpc.statuses.set(SIG, { confirmationStatus: "confirmed", err: null });
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirming");

    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    const done = ok(await reconcilePayment(deps, p.ref));
    expect(done.payment).toMatchObject({ status: "confirmed", verification: "verified", receivedUsdcBaseUnits: "5991920", signature: SIG });
    expect(done.payment).not.toHaveProperty("order_transaction");
    // reconcile is idempotent
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirmed");
  });

  it("uses on-chain amounts, ignoring what Jupiter reported", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce({ kind: "success", response: { status: "Success", code: 0, signature: SIG, totalOutputAmount: "999999999" } });
    await executePayment(deps, execInput(p));
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "123" }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.receivedUsdcBaseUnits).toBe("123");
  });

  it("never marks Paid when Jupiter claims success but the chain shows a different recipient", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce(success());
    await executePayment(deps, execInput(p));
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, recipient: GAS_PAYER }));
    const r = ok(await reconcilePayment(deps, p.ref));
    expect(r.payment).toMatchObject({ status: "requires_review", verification: "mismatch", receivedUsdcBaseUnits: null });
    expect(r.payment.failure).toContain("did not match");
    // stays in review on repeat, no duplicate events
    await reconcilePayment(deps, p.ref);
    const events = await db.query<{ n: string }>("select count(*)::text as n from payment_events e join payments p on p.id = e.payment_id where p.reference = $1 and e.event_type = 'needs_review'", [p.ref]);
    expect(events.rows[0].n).toBe("1");
  });

  it("marks failed when the finalized transaction errored on chain", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce({ kind: "failed", response: { status: "Failed", code: -1000, signature: SIG } });
    expect(ok(await executePayment(deps, execInput(p))).payment.status).toBe("confirming");
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, err: { InstructionError: [1, "Custom"] } }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("failed");
  });

  it("treats a Jupiter timeout as ambiguous, never as failure, and recovers by reading the chain", async () => {
    fresh();
    const p = await placed();
    execute.mockRejectedValueOnce(new JupiterError("timeout"));
    const r = ok(await executePayment(deps, execInput(p)));
    expect(r.payment.status).toBe("confirming");
    expect(r.payment.failure).toContain("Do not pay again");

    // Not visible yet and the blockhash is still valid: keep waiting.
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirming");
    // The transaction lands.
    rpc.finalize(SIG, await finalizedTx({ signature: SIG }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirmed");
  });

  it("fails an unlanded transaction only after its blockhash is no longer valid", async () => {
    fresh();
    const p = await placed();
    execute.mockRejectedValueOnce(new JupiterError("network"));
    await executePayment(deps, execInput(p));
    rpc.blockhashValid = false;
    expect(ok(await reconcilePayment(deps, p.ref)).payment).toMatchObject({ status: "failed" });
    expect((await store.get(p.ref))?.failure_code).toBe("not_landed");
  });

  it("does not fail a transaction that landed just before its blockhash expired", async () => {
    fresh();
    const p = await placed();
    execute.mockRejectedValueOnce(new JupiterError("timeout"));
    await executePayment(deps, execInput(p));
    rpc.blockhashValid = false;
    rpc.finalize(SIG, await finalizedTx({ signature: SIG }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirmed");
  });

  it("recovers a co-signed (gasless/RFQ) payment whose signature was unknown, by blockhash lookup", async () => {
    fresh();
    order.mockImplementation(async (p: { inputMint: string; amount: string; taker?: string }) => orderFixture({ gasless: true, router: "jupiterz", inputMint: p.inputMint, inAmount: p.amount, taker: p.taker }));
    const p = await placed();
    execute.mockRejectedValueOnce(new JupiterError("timeout"));
    // Taker signs slot 1, the fee payer slot is filled by Jupiter later.
    const input = execInput(p, { signedTransaction: sign(p.tx, walletSig, 1) });
    expect(ok(await executePayment(deps, input)).payment).toMatchObject({ status: "confirming", signature: null });

    const real = bs58.encode(new Uint8Array(64).fill(100 + sigCounter));
    rpc.recent = [real];
    rpc.finalize(real, await finalizedTx({ signature: real }));
    const done = ok(await reconcilePayment(deps, p.ref));
    expect(done.payment).toMatchObject({ status: "confirmed", signature: real });
  });

  it("attaches the signature Jupiter returns when it was not known before execute", async () => {
    fresh();
    order.mockImplementation(async (p: { inputMint: string; amount: string; taker?: string }) => orderFixture({ gasless: true, inputMint: p.inputMint, inAmount: p.amount, taker: p.taker }));
    const p = await placed();
    const feePayerSig = bs58.encode(new Uint8Array(64).fill(100 + sigCounter));
    execute.mockResolvedValueOnce(success(feePayerSig));
    const r = ok(await executePayment(deps, execInput(p, { signedTransaction: sign(p.tx, walletSig, 1) })));
    expect(r.payment.signature).toBe(feePayerSig);
    rpc.finalize(feePayerSig, await finalizedTx({ signature: feePayerSig }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirmed");
  });

  it("sends a signature that differs from the signed transaction to review", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce(success(sigOf(250)));
    expect(ok(await executePayment(deps, execInput(p))).payment.status).toBe("requires_review");
  });

  it("fails immediately when Jupiter rejects without sending", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce({ kind: "rejected", code: -2, error: "bad tx" });
    expect(ok(await executePayment(deps, execInput(p))).payment).toMatchObject({ status: "failed" });
    // the same order cannot be paid again
    execute.mockClear();
    expect(await executePayment(deps, execInput(p))).toMatchObject({ ok: false, status: 409 });
    expect(execute).not.toHaveBeenCalled();
  });

  it("a duplicate execute with the same idempotency key does not call Jupiter twice", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValue(success());
    const input = execInput(p);
    await executePayment(deps, input);
    ok(await executePayment(deps, input));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await executePayment(deps, { ...input, requestId: "other" })).toMatchObject({ ok: false, error: "idempotency_conflict" });
  });

  it("a second execute with a new key for an in-flight payment is refused", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValue(success());
    await executePayment(deps, execInput(p));
    expect(await executePayment(deps, execInput(p))).toMatchObject({ ok: false, status: 409, error: "not_awaiting_signature" });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("concurrent executes with different keys reach Jupiter once", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValue(success());
    await Promise.all([1, 2, 3].map(() => executePayment(deps, execInput(p))));
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("order binding (never trust the client transaction)", () => {
  it("rejects a transaction whose message differs from the ordered one", async () => {
    fresh();
    const p = await placed();
    const tampered = buildTx({ keys: [PAYER, addr(80)], sigs: [walletSig], blockhash: BLOCKHASH });
    expect(await executePayment(deps, execInput(p, { signedTransaction: tampered }))).toMatchObject({ ok: false, status: 422, error: "order_binding" });
    expect(execute).not.toHaveBeenCalled();
    expect((await store.get(p.ref))?.payment_status).toBe("awaiting_signature");
  });

  it("refuses a swap whose message changed version even when a Lighthouse instruction was added", async () => {
    fresh();
    const p = await placed();
    const guard = { programId: LIGHTHOUSE_PROGRAM, accounts: [{ key: PAYER, signer: true, writable: true }], data: "01" };
    const res = await executePayment(deps, execInput(p, { signedTransaction: modifiedTx(p.tx, [guard], walletSig) }));
    expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
    expect(execute).not.toHaveBeenCalled();
  });

  it("tells a wrong request id apart from a changed transaction", async () => {
    fresh();
    const p = await placed();
    expect(await executePayment(deps, execInput(p, { requestId: "someone-elses" }))).toMatchObject({ error: "order_binding", message: ORDER_UPDATED_MESSAGE });
    expect(await executePayment(deps, execInput(p, { signedTransaction: p.tx }))).toMatchObject({ error: "order_binding", message: WALLET_CHANGED_MESSAGE });
  });

  it("rejects an unsigned transaction, a wrong request id and a stranger", async () => {
    fresh();
    const p = await placed();
    expect(await executePayment(deps, execInput(p, { signedTransaction: p.tx }))).toMatchObject({ ok: false, error: "order_binding" });
    expect(await executePayment(deps, execInput(p, { requestId: "someone-elses" }))).toMatchObject({ ok: false, error: "order_binding" });
    expect(await executePayment(deps, execInput(p, { userId: IDS.other }))).toMatchObject({ ok: false, status: 404 });
    expect(await executePayment(deps, execInput(p, { signedTransaction: "!!" }))).toMatchObject({ ok: false, status: 400 });
    expect(execute).not.toHaveBeenCalled();
  });

  it("expires an order that was not signed in time and refuses to execute it", async () => {
    fresh();
    const p = await placed();
    let t = Date.now();
    const late: PaymentDeps = { ...deps, now: () => (t += 3_600_000) };
    expect(await executePayment(late, execInput(p))).toMatchObject({ ok: false, status: 410, error: "order_expired" });
    expect((await store.get(p.ref))?.payment_status).toBe("expired");
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects a signature already used by another payment", async () => {
    fresh();
    const a = await placed();
    execute.mockResolvedValue(success());
    await executePayment(deps, execInput(a));
    const b = await placed();
    const r = await executePayment(deps, execInput(b));
    expect(r).toMatchObject({ ok: false, status: 409, error: "signature_in_use" });
    expect((await store.get(b.ref))?.payment_status).toBe("awaiting_signature");
  });
});

describe("reconciliation", () => {
  it("reports unavailable verification without changing state when RPC is down", async () => {
    fresh();
    const p = await placed();
    execute.mockResolvedValueOnce(success());
    await executePayment(deps, execInput(p));
    rpc.down = true;
    const r = ok(await reconcilePayment(deps, p.ref));
    expect(r.verificationUnavailable).toBe(true);
    expect(r.payment.status).toBe("confirming");
  });

  it("expires unsigned orders and ignores terminal payments", async () => {
    fresh();
    const p = await placed();
    let t = Date.now();
    const late: PaymentDeps = { ...deps, now: () => (t += 3_600_000) };
    expect(ok(await reconcilePayment(late, p.ref)).payment.status).toBe("expired");
    expect(ok(await reconcilePayment(late, p.ref)).payment.status).toBe("expired");
    expect(await reconcilePayment(deps, "pay_missing")).toMatchObject({ ok: false, status: 404 });
  });

  it("the stale sweep settles payments that finalized while nobody was polling", async () => {
    fresh();
    const p = await placed();
    execute.mockRejectedValueOnce(new JupiterError("timeout"));
    await executePayment(deps, execInput(p));
    await db.exec("alter table payments disable trigger payments_updated_at");
    await db.query("update payments set updated_at = now() - interval '10 minutes' where reference = $1", [p.ref]);
    await db.exec("alter table payments enable trigger payments_updated_at");
    rpc.finalize(SIG, await finalizedTx({ signature: SIG }));
    const sweep = await reconcileStale(deps, { idleSeconds: 30, limit: 50 });
    expect(sweep.processed).toBeGreaterThanOrEqual(1);
    expect((await store.get(p.ref))?.payment_status).toBe("confirmed");
  });
});

describe("parse helper sanity", () => {
  it("the signing helper only fills the signature slot", async () => {
    const o = await orderFixture();
    const signed = sign(o.transaction as string, walletSig);
    expect(Buffer.from(parseTransaction(signed).messageBytes).equals(Buffer.from(parseTransaction(o.transaction as string).messageBytes))).toBe(true);
  });
});

describe("wallet added Lighthouse checks on Jupiter swaps with lookup tables (D-45)", () => {
  const JUP = addr(40);
  const TABLE = addr(43);
  const lut = (i: number) => `lut:${TABLE}:${i}`;
  const payerKey = { key: PAYER, signer: true, writable: true };
  const spec = async (): Promise<V0Spec> => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    return {
      feePayer: PAYER,
      writable: [ata],
      readonly: [JUP, TOKEN_PROGRAM],
      lookups: [{ table: TABLE, writable: [1, 2], readonly: [5, 6] }],
      instructions: [
        {
          programId: JUP,
          accounts: [payerKey, { key: ata, signer: false, writable: true }, { key: lut(1), signer: false, writable: true }, { key: lut(5), signer: false, writable: false }],
          data: "aabbcc",
        },
      ],
      blockhash: BLOCKHASH,
    };
  };
  const guarded = (b: V0Spec): V0Spec => ({
    ...b,
    readonly: [...b.readonly, LIGHTHOUSE_PROGRAM, addr(90)],
    instructions: [...b.instructions, { programId: LIGHTHOUSE_PROGRAM, accounts: [payerKey, { key: addr(90), signer: false, writable: false }], data: "0102" }],
  });
  async function placedSwap(router: "metis" | "jupiterz" | "dflow" | "okx") {
    fresh();
    clearJupiterzNotes();
    const base = await spec();
    rpc.lookupTables.set(TABLE, Array.from({ length: 10 }, (_, i) => lut(i)));
    order.mockImplementation(async (p: { inputMint: string; amount: string; taker?: string }) =>
      orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker, router, transaction: txOf(compileV0(base), null) }),
    );
    const p = await placed();
    return { p, base, signed: txOf(compileV0(guarded(base)), walletSig) };
  }

  it("accepts a swap with lookup tables plus Lighthouse, sends it through /execute and records the path", async () => {
    const { p, signed } = await placedSwap("metis");
    execute.mockResolvedValueOnce(success());
    const r = ok(await executePayment(deps, execInput(p, { signedTransaction: signed })));
    expect(r.payment.status).toBe("confirming");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0].signedTransaction).toBe(signed);
    expect(rpc.sent).toHaveLength(0);
    const ev = await db.query<{ evidence: { submissionPath?: string } }>("select execute_evidence as evidence from payments where reference = $1", [p.ref]);
    expect(ev.rows[0].evidence.submissionPath).toBe("execute");
  });

  it("falls back to the server RPC exactly once, with the identical signed bytes, when /execute refuses the modified swap", async () => {
    const { p, signed } = await placedSwap("dflow");
    execute.mockResolvedValueOnce({ kind: "rejected", code: -3, error: "Invalid message bytes" });
    const r = ok(await executePayment(deps, execInput(p, { signedTransaction: signed })));
    expect(r.payment.status).toBe("confirming");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(rpc.sent).toEqual([signed]);
    // The same payment cannot be submitted again.
    expect(await executePayment(deps, execInput(p, { signedTransaction: signed }))).toMatchObject({ ok: false, status: 409 });
    expect(rpc.sent).toHaveLength(1);
    const ev = await db.query<{ evidence: { submissionPath?: string } }>("select execute_evidence as evidence from payments where reference = $1", [p.ref]);
    expect(ev.rows[0].evidence.submissionPath).toBe("execute_then_rpc");
  });

  it("does not resend through RPC when /execute is ambiguous (timeout) and leaves it to the chain", async () => {
    const { p, signed } = await placedSwap("metis");
    execute.mockRejectedValueOnce(new JupiterError("timeout"));
    expect(ok(await executePayment(deps, execInput(p, { signedTransaction: signed }))).payment.status).toBe("confirming");
    expect(rpc.sent).toHaveLength(0);
  });

  it("an RPC error on the fallback is ambiguous, not a failure, and is never retried", async () => {
    const { p, signed } = await placedSwap("okx");
    execute.mockResolvedValueOnce({ kind: "rejected", code: -2, error: "bad" });
    rpc.sendError = new RpcError("unavailable");
    expect(ok(await executePayment(deps, execInput(p, { signedTransaction: signed }))).payment.status).toBe("confirming");
    expect(rpc.sent).toHaveLength(0);
  });

  describe("wallet route set (D-48)", () => {
    const excluded = () => order.mock.calls.at(-1)?.[0]?.excludeRouters;
    for (const [wallet, want] of [["phantom", "jupiterz"], ["solflare", undefined], ["backpack", undefined], ["jupiter", undefined], ["trust", undefined], ["embedded", undefined], [undefined, undefined], ["Phantom", undefined], ["unknown", undefined], ["phantom ", undefined]] as const) {
      it(`${String(wallet)} requests ${want ? "excludeRouters=jupiterz" : "all routes"}`, async () => {
        fresh();
        clearJupiterzNotes();
        ok(await createOrder(deps, orderInput({ signingWallet: wallet })));
        expect(excluded()).toBe(want);
        expect(order.mock.calls.at(-1)?.[0]).toMatchObject({ inputMint: WSOL, outputMint: USDC, amount: "100000000", taker: PAYER, receiver: RECIPIENT });
      });
    }

    it("only changes the route set: the same order is built for Phantom as for no wallet", async () => {
      fresh();
      clearJupiterzNotes();
      ok(await createOrder(deps, orderInput({ signingWallet: "phantom" })));
      const { excludeRouters, ...rest } = order.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(excludeRouters).toBe("jupiterz");
      expect(rest).toEqual({ inputMint: WSOL, outputMint: USDC, amount: "100000000", taker: PAYER, receiver: RECIPIENT });
    });

    it("keeps the 10 minute exclusion after a refusal as a fallback for any wallet", async () => {
      fresh();
      clearJupiterzNotes();
      const { p, signed } = await placedSwap("jupiterz");
      await executePayment(deps, execInput(p, { signedTransaction: signed }));
      order.mockClear();
      ok(await createOrder(deps, orderInput({ signingWallet: "solflare" })));
      expect(excluded()).toBe("jupiterz");
      clearJupiterzNotes();
      order.mockClear();
      ok(await createOrder(deps, orderInput({ signingWallet: "solflare" })));
      expect(excluded()).toBeUndefined();
    });
  });

  it("refuses a modified JupiterZ swap with a clear message, sends nothing, and the next order for that payer excludes jupiterz", async () => {
    const { p, signed } = await placedSwap("jupiterz");
    const res = await executePayment(deps, execInput(p, { signedTransaction: signed }));
    expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding", message: WALLET_CHECKS_ROUTE_MESSAGE });
    expect(WALLET_CHECKS_ROUTE_MESSAGE).toBe("Your wallet added extra checks this route does not allow, so Paydeck did not send it. Nothing was charged. Try again; Paydeck will pick a different route.");
    expect(execute).not.toHaveBeenCalled();
    expect(rpc.sent).toHaveLength(0);
    expect((await store.get(p.ref))?.payment_status).toBe("awaiting_signature");
    order.mockClear();
    await placed();
    expect(order).toHaveBeenCalledWith(expect.objectContaining({ taker: PAYER, excludeRouters: "jupiterz" }));
    clearJupiterzNotes();
  });

  it("refuses a swap with a changed instruction, a new writable account or a table entry pointing elsewhere, and sends nothing", async () => {
    const { p, base } = await placedSwap("metis");
    const changed = guarded(base);
    changed.instructions[0] = { ...changed.instructions[0], data: "aabbdd" };
    const writableNew = guarded(base);
    writableNew.writable = [...base.writable, addr(91)];
    writableNew.instructions[1] = { ...writableNew.instructions[1], accounts: [payerKey, { key: addr(91), signer: false, writable: true }] };
    // The swap instruction now points at a different table entry, so it resolves to a different address.
    const tables = guarded(base);
    tables.lookups = [{ table: TABLE, writable: [1, 2], readonly: [7, 6] }];
    tables.instructions[0] = { ...tables.instructions[0], accounts: [payerKey, base.instructions[0].accounts[1], base.instructions[0].accounts[2], { key: lut(7), signer: false, writable: false }] };
    for (const bad of [changed, writableNew, tables]) {
      const r = await executePayment(deps, execInput(p, { signedTransaction: txOf(compileV0(bad), walletSig) }));
      expect(r).toMatchObject({ ok: false, status: 422, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
    }
    expect(execute).not.toHaveBeenCalled();
    expect(rpc.sent).toHaveLength(0);
  });

  it("refuses a modified swap when its lookup table cannot be resolved by the server, and sends nothing (D-47)", async () => {
    const { p, signed } = await placedSwap("metis");
    rpc.lookupTables.clear();
    const r = await executePayment(deps, execInput(p, { signedTransaction: signed }));
    expect(r).toMatchObject({ ok: false, status: 422, error: "order_binding", message: WALLET_CHANGED_MESSAGE });
    rpc.down = true;
    rpc.lookupTables.set(TABLE, Array.from({ length: 10 }, (_, i) => lut(i)));
    expect(await executePayment(deps, execInput(p, { signedTransaction: signed }))).toMatchObject({ ok: false, status: 422 });
    expect(execute).not.toHaveBeenCalled();
    expect(rpc.sent).toHaveLength(0);
  });

  it("verifies a finalized swap that carries Lighthouse instructions and records Paid only from balance changes", async () => {
    const { p, signed } = await placedSwap("metis");
    execute.mockResolvedValueOnce(success());
    ok(await executePayment(deps, execInput(p, { signedTransaction: signed })));
    const lighthouseIx = { programId: LIGHTHOUSE_PROGRAM, accounts: [PAYER, addr(90)], data: "3Bxs" };
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, extraInstructions: [lighthouseIx] }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("confirmed");
  });

  it("records Failed, not Paid, when a Lighthouse assertion fails the transaction on chain, and never retries", async () => {
    const { p, signed } = await placedSwap("dflow");
    execute.mockResolvedValueOnce({ kind: "rejected", code: -3, error: "Invalid message bytes" });
    ok(await executePayment(deps, execInput(p, { signedTransaction: signed })));
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, err: { InstructionError: [1, { Custom: 6005 }] } }));
    expect(ok(await reconcilePayment(deps, p.ref)).payment.status).toBe("failed");
    await reconcilePayment(deps, p.ref);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(rpc.sent).toHaveLength(1);
  });
});

/** Captures the JSON log lines the service writes through console.warn. */
function captureWarnings() {
  const lines: Record<string, unknown>[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
    try {
      lines.push(JSON.parse(String(line)));
    } catch {
      // not a structured line
    }
  });
  return { lines, restore: () => spy.mockRestore() };
}

describe("refused signed transactions are logged and safe (D-46)", () => {
  const ctx = { walletName: "Phantom", walletPlatform: "extension" as const };

  it("logs wallet, platform, flow and rule for a changed swap, sends nothing and says nothing was charged", async () => {
    fresh();
    const p = await placed();
    const cap = captureWarnings();
    try {
      const guard = { programId: LIGHTHOUSE_PROGRAM, accounts: [{ key: PAYER, signer: true, writable: true }], data: "01" };
      const res = await executePayment(deps, execInput(p, { ...ctx, signedTransaction: modifiedTx(p.tx, [guard], walletSig) }));
      expect(res).toMatchObject({ ok: false, status: 422, error: "order_binding" });
      expect((res as { message: string }).message).toContain("Nothing was charged");
      const ev = cap.lines.find((l) => l.event === "wallet_signing_refused");
      expect(ev).toMatchObject({ wallet: "Phantom", platform: "extension", flow: "swap", reference: p.ref });
      expect(typeof ev?.rule).toBe("string");
      expect(JSON.stringify(ev)).not.toContain(PAYER);
      expect(JSON.stringify(ev)).not.toContain(RECIPIENT);
    } finally {
      cap.restore();
    }
    expect(execute).not.toHaveBeenCalled();
    expect(rpc.sent).toHaveLength(0);
    expect((await store.get(p.ref))?.payment_status).toBe("awaiting_signature");
  });

  it("logs unknown wallet and platform when the client sent none, and the rule for an unparseable body", async () => {
    fresh();
    const p = await placed();
    const cap = captureWarnings();
    try {
      const res = await executePayment(deps, execInput(p, { signedTransaction: "!!" }));
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect((res as { message: string }).message).toContain("Nothing was charged");
      expect(cap.lines.find((l) => l.event === "wallet_signing_refused")).toMatchObject({ wallet: "unknown", platform: "unknown", rule: "unparseable" });
    } finally {
      cap.restore();
    }
  });

  it("logs the JupiterZ refusal", async () => {
    clearJupiterzNotes();
    const base = await (async () => {
      const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
      const payerKey = { key: PAYER, signer: true, writable: true };
      return { feePayer: PAYER, writable: [ata], readonly: [addr(40), TOKEN_PROGRAM], lookups: [], instructions: [{ programId: addr(40), accounts: [payerKey, { key: ata, signer: false, writable: true }], data: "aabbcc" }], blockhash: BLOCKHASH } as V0Spec;
    })();
    fresh();
    order.mockImplementation(async (q: { inputMint: string; amount: string; taker?: string }) =>
      orderFixture({ inputMint: q.inputMint, inAmount: q.amount, taker: q.taker, router: "jupiterz", transaction: txOf(compileV0(base), null) }),
    );
    const p = await placed();
    const guarded: V0Spec = { ...base, readonly: [...base.readonly, LIGHTHOUSE_PROGRAM], instructions: [...base.instructions, { programId: LIGHTHOUSE_PROGRAM, accounts: [{ key: PAYER, signer: true, writable: true }], data: "01" }] };
    const cap = captureWarnings();
    try {
      await executePayment(deps, execInput(p, { ...ctx, walletPlatform: "in-app", signedTransaction: txOf(compileV0(guarded), walletSig) }));
      expect(cap.lines.find((l) => l.event === "wallet_signing_refused")).toMatchObject({ wallet: "Phantom", platform: "in-app", flow: "jupiterz", rule: "rfq_market_maker_signed" });
    } finally {
      cap.restore();
      clearJupiterzNotes();
    }
  });

  it("refuses a JupiterZ swap when the wallet changed only the ComputeBudget, and sends nothing", async () => {
    clearJupiterzNotes();
    const BUDGET = "ComputeBudget111111111111111111111111111111";
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const payerKey = { key: PAYER, signer: true, writable: true };
    const swap = { programId: addr(40), accounts: [payerKey, { key: ata, signer: false, writable: true }], data: "aabbcc" };
    const limit = { programId: BUDGET, accounts: [], data: `02${Buffer.from(new Uint32Array([300_000]).buffer).toString("hex")}` };
    const spec = (instructions: V0Spec["instructions"]): V0Spec => ({ feePayer: PAYER, writable: [ata], readonly: [addr(40), BUDGET], lookups: [], instructions, blockhash: BLOCKHASH });
    fresh();
    order.mockImplementation(async (q: { inputMint: string; amount: string; taker?: string }) =>
      orderFixture({ inputMint: q.inputMint, inAmount: q.amount, taker: q.taker, router: "jupiterz", transaction: txOf(compileV0(spec([swap])), null) }),
    );
    const p = await placed();
    const cap = captureWarnings();
    try {
      const res = await executePayment(deps, execInput(p, { ...ctx, walletPlatform: "in-app", signedTransaction: txOf(compileV0(spec([limit, swap])), walletSig) }));
      expect(res.ok).toBe(false);
      expect(execute).not.toHaveBeenCalled();
      expect(cap.lines.find((l) => l.event === "wallet_signing_refused")).toMatchObject({ flow: "jupiterz", rule: "rfq_market_maker_signed" });
    } finally {
      cap.restore();
      clearJupiterzNotes();
    }
  });

  it("strips control characters from the wallet name in the refusal log", async () => {
    clearJupiterzNotes();
    fresh();
    const p = await placed();
    const cap = captureWarnings();
    try {
      await executePayment(deps, execInput(p, { ...ctx, walletName: "Phan\ntom\u001b[31m\u202e", signedTransaction: "AAAA" }));
      const line = cap.lines.find((l) => l.event === "wallet_signing_refused");
      expect(line?.wallet).toBe("Phantom[31m");
    } finally {
      cap.restore();
    }
  });

  it("accepts a wallet changed ComputeBudget on an aggregator swap within the caps and refuses it beyond them", async () => {
    clearJupiterzNotes();
    const JUP = addr(40);
    const BUDGET = "ComputeBudget111111111111111111111111111111";
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const swap = { programId: JUP, accounts: [{ key: PAYER, signer: true, writable: true }, { key: ata, signer: false, writable: true }], data: "aabbcc" };
    const limit = (n: number) => ({ programId: BUDGET, accounts: [], data: `02${Buffer.from(new Uint32Array([n]).buffer).toString("hex")}` });
    const price = (n: bigint) => ({ programId: BUDGET, accounts: [], data: `03${Buffer.from(new BigUint64Array([n]).buffer).toString("hex")}` });
    const spec = (instructions: V0Spec["instructions"]): V0Spec => ({ feePayer: PAYER, writable: [ata], readonly: [JUP, BUDGET], lookups: [], instructions, blockhash: BLOCKHASH });
    for (const [prices, expectOk] of [[20_000n, true], [100_000_000_000n, false]] as const) {
      fresh();
      order.mockImplementation(async (q: { inputMint: string; amount: string; taker?: string }) =>
        orderFixture({ inputMint: q.inputMint, inAmount: q.amount, taker: q.taker, router: "metis", transaction: txOf(compileV0(spec([limit(400_000), price(5_000n), swap])), null) }),
      );
      const p = await placed();
      execute.mockResolvedValueOnce(success());
      const res = await executePayment(deps, execInput(p, { signedTransaction: txOf(compileV0(spec([limit(600_000), price(prices), swap])), walletSig) }));
      expect(res.ok).toBe(expectOk);
      expect(execute).toHaveBeenCalledTimes(expectOk ? 1 : 0);
    }
  });
});
