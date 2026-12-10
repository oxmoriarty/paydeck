import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { JupiterError, type ExecuteOutcome } from "@/lib/jupiter/client";
import { MarketService } from "@/lib/market/service";
import { createOrder, executePayment, processDueReconciliations, runReconcileAttempt, type PaymentDeps } from "@/lib/payments/service";
import { backoffSeconds, MAX_RECONCILE_ATTEMPTS } from "@/lib/payments/retry-policy";
import { PaymentStore } from "@/lib/payments/store";
import { mintAccount, pool, poolsResponse, token } from "../fixtures/market";
import { orderFixture, WSOL } from "../fixtures/jupiter";
import { addr, finalizedTx, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { as, createDb } from "./db-harness";
import { FakeRpc, IDS, pgliteRpc, seedUsers } from "./payments-harness";

vi.mock("server-only", () => ({}));

let db: PGlite;
let store: PaymentStore;
let rpc: FakeRpc;
let execute: ReturnType<typeof vi.fn>;
let deps: PaymentDeps;
let keyN = 0;
let sigCounter = 100;
let walletSig = new Uint8Array(64);
let SIG = "";
const key = () => `retry-key-${++keyN}-abcdefgh`;
const svc = { role: "service_role" } as const;

const market = () =>
  new MarketService({
    client: {
      tokenPools: async () => poolsResponse([pool({ address: "PoolA", mint: WSOL })], [token(WSOL)]),
      topSolanaPools: async () => poolsResponse([]),
      exchangeRates: async () => ({ data: { rates: {} } }) as never,
    },
    fetchMints: async (mints) => mints.map(() => mintAccount(TOKEN_PROGRAM)),
  });

function depsFor(s: PaymentStore): PaymentDeps {
  return {
    store: s,
    rpc,
    jupiter: {
      getOrder: (async (p: { inputMint: string; amount: string; taker?: string }) => orderFixture({ inputMint: p.inputMint, inAmount: p.amount, taker: p.taker })) as never,
      execute: execute as never,
    },
    market: market(),
    config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, orderExpirySeconds: 60 },
  };
}

beforeAll(async () => {
  db = await createDb();
  store = new PaymentStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(60) });
});

function fresh() {
  sigCounter += 1;
  walletSig = new Uint8Array(64).fill(sigCounter);
  SIG = bs58.encode(walletSig);
  rpc = new FakeRpc();
  execute = vi.fn();
  deps = depsFor(store);
}

function sign(tx: string): string {
  const bytes = Buffer.from(tx, "base64");
  bytes.set(walletSig, 1);
  return bytes.toString("base64");
}

const success = (): ExecuteOutcome => ({ kind: "success", response: { status: "Success", code: 0, signature: SIG, totalOutputAmount: "5000000" } });

/** Orders and executes a payment. The default execute response is Jupiter success with a signature. */
async function executed(outcome: ExecuteOutcome | Error = success(), afterOrder?: () => void) {
  const o = await createOrder(deps, {
    payer: { userId: IDS.payer, wallet: PAYER },
    recipient: { userId: IDS.recipient, wallet: RECIPIENT },
    inputMint: WSOL,
    inputAmountBaseUnits: 100_000_000n,
    idempotencyKey: key(),
  });
  if (!o.ok) throw new Error(JSON.stringify(o));
  afterOrder?.();
  if (outcome instanceof Error) execute.mockRejectedValueOnce(outcome);
  else execute.mockResolvedValueOnce(outcome);
  const r = await executePayment(deps, {
    userId: IDS.payer,
    reference: o.payment.reference,
    requestId: o.requestId as string,
    signedTransaction: sign(o.transaction as string),
    idempotencyKey: key(),
  });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { ref: o.payment.reference, view: r.payment };
}

const row = async (ref: string) => (await store.get(ref))!;
const attempts = (ref: string) =>
  as<{ attempt_no: number; trigger_source: string; outcome: string; retryable: boolean; next_retry_at: string | null }>(
    db,
    svc,
    "select a.* from payment_reconcile_attempts a join payments p on p.id = a.payment_id where p.reference = $1 order by attempt_no",
    [ref],
  );
/** Simulates time passing: the persisted next_retry_at is now in the past. */
const makeDue = (ref: string) => db.query("update payments set next_retry_at = now() - interval '1 second' where reference = $1", [ref]);
const secondsUntilRetry = async (ref: string) => {
  const r = await as<{ s: string }>(db, svc, "select extract(epoch from (next_retry_at - last_attempt_at)) as s from payments where reference = $1", [ref]);
  return Math.round(Number(r[0].s));
};

describe("immediate reconciliation (primary path)", () => {
  it("verifies right after execute returns a signature and settles when the tx is already finalized", async () => {
    fresh();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    const { ref, view } = await executed();
    expect(view).toMatchObject({ status: "confirmed", verification: "verified", receivedUsdcBaseUnits: "5991920" });
    const log = await attempts(ref);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ attempt_no: 1, trigger_source: "immediate", outcome: "settled", retryable: false });
    expect(await row(ref)).toMatchObject({ reconcile_state: "resolved", next_retry_at: null, last_error: null, reconcile_attempts: 1 });
  });

  it("persists the signature and execute evidence before verification and schedules a retry when the tx is not on chain yet", async () => {
    fresh();
    const { ref, view } = await executed();
    expect(view.status).toBe("confirming");
    const p = await row(ref);
    expect(p.transaction_signature).toBe(SIG);
    expect(p).toMatchObject({ reconcile_state: "pending", reconcile_attempts: 1, last_error: "not_found" });
    expect(p.next_retry_at).not.toBeNull();
    expect(await secondsUntilRetry(ref)).toBe(backoffSeconds(1));
    expect((await attempts(ref))[0]).toMatchObject({ outcome: "not_found", retryable: true });
  });

  it("records a not finalized observation (confirmed only) as temporary", async () => {
    fresh();
    rpc.statuses.set(SIG, { confirmationStatus: "confirmed", err: null });
    const { ref } = await executed();
    expect(await row(ref)).toMatchObject({ payment_status: "confirming", last_error: "not_finalized", reconcile_state: "pending" });
  });

  it("treats an RPC outage as temporary, never as a failure", async () => {
    fresh();
    const { ref } = await executed(success(), () => (rpc.down = true));
    expect(await row(ref)).toMatchObject({ payment_status: "confirming", last_error: "rpc_error", reconcile_state: "pending" });
    expect((await attempts(ref))[0]).toMatchObject({ outcome: "rpc_error", retryable: true });
  });

  it("an ambiguous execute (timeout) is also reconciled immediately and then retried", async () => {
    fresh();
    const { ref } = await executed(new JupiterError("timeout"));
    expect(await row(ref)).toMatchObject({ payment_status: "confirming", reconcile_attempts: 1, reconcile_state: "pending" });
  });
});

describe("persisted retries", () => {
  it("does not run before next_retry_at and follows capped exponential backoff across repeated attempts", async () => {
    fresh();
    const { ref } = await executed();
    // Not due: nothing runs and no attempt is consumed.
    expect(await runReconcileAttempt(deps, ref, "scheduled")).toMatchObject({ ran: false, skipped: "not_due" });
    expect((await row(ref)).reconcile_attempts).toBe(1);

    for (let n = 2; n <= 9; n++) {
      await makeDue(ref);
      const a = await runReconcileAttempt(deps, ref, "scheduled");
      expect(a).toMatchObject({ ran: true, attemptNo: n, result: "retry", outcome: "not_found" });
      expect(await secondsUntilRetry(ref)).toBe(backoffSeconds(n));
    }
    expect(backoffSeconds(9)).toBe(3600);
    const log = await attempts(ref);
    expect(log.map((l) => l.attempt_no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(log.every((l) => l.retryable && l.next_retry_at)).toBe(true);
  });

  it("survives a restart: a new store and deps instance continues from the database state alone", async () => {
    fresh();
    const { ref } = await executed();
    const before = await row(ref);
    // "Restart": every in-memory object is discarded and rebuilt.
    const restarted = depsFor(new PaymentStore(pgliteRpc(db)));
    expect(await runReconcileAttempt(restarted, ref, "scheduled")).toMatchObject({ ran: false, skipped: "not_due" });
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    await makeDue(ref);
    const a = await runReconcileAttempt(restarted, ref, "scheduled");
    expect(a).toMatchObject({ ran: true, attemptNo: before.reconcile_attempts + 1, result: "resolved", outcome: "settled" });
    expect((await row(ref)).payment_status).toBe("confirmed");
  });

  it("scheduled recovery: the sweep settles a payment that finalized while nobody was polling", async () => {
    fresh();
    const { ref } = await executed();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    await makeDue(ref);
    const tally = await processDueReconciliations(deps, { limit: 25, source: "scheduled" });
    expect(tally.resolved).toBeGreaterThanOrEqual(1);
    expect(await row(ref)).toMatchObject({ payment_status: "confirmed", reconcile_state: "resolved" });
    expect((await attempts(ref)).map((a) => a.trigger_source)).toEqual(["immediate", "scheduled"]);
  });

  it("the sweep only takes due payments and respects the batch bound", async () => {
    fresh();
    const a = await executed();
    fresh();
    const b = await executed();
    fresh();
    const c = await executed();
    await makeDue(a.ref);
    await makeDue(b.ref);
    const tally = await processDueReconciliations(deps, { limit: 1, source: "scheduled" });
    expect(tally.found).toBe(1);
    expect((await row(c.ref)).reconcile_attempts).toBe(1);
    expect((await row(a.ref)).reconcile_attempts + (await row(b.ref)).reconcile_attempts).toBe(3);
  });

  it("opportunistic processing handles due retries without the scheduler", async () => {
    fresh();
    const { ref } = await executed();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    await makeDue(ref);
    await processDueReconciliations(deps, { limit: 50, source: "opportunistic" });
    expect((await row(ref)).payment_status).toBe("confirmed");
    expect((await attempts(ref)).at(-1)?.trigger_source).toBe("opportunistic");
  });
});

describe("idempotent claim", () => {
  it("duplicate concurrent scheduler runs claim a payment once and settle once", async () => {
    fresh();
    const { ref } = await executed();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    await makeDue(ref);
    const runs = await Promise.all(Array.from({ length: 6 }, () => runReconcileAttempt(deps, ref, "scheduled")));
    expect(runs.filter((r) => r.ran)).toHaveLength(1);
    expect(runs.filter((r) => !r.ran).every((r) => ["leased", "not_eligible"].includes(r.skipped as string))).toBe(true);
    const p = await row(ref);
    expect(p.payment_status).toBe("confirmed");
    expect(p.reconcile_attempts).toBe(2);
    const events = await as<{ n: string }>(db, svc, "select count(*) n from payment_events e join payments p on p.id = e.payment_id where p.reference = $1 and e.to_status = 'confirmed'", [ref]);
    expect(Number(events[0].n)).toBe(1);
  });

  it("two sequential sweeps do not repeat work, and no second payment is ever created", async () => {
    fresh();
    const { ref } = await executed();
    await makeDue(ref);
    const before = await as<{ n: string }>(db, svc, "select count(*) n from payments");
    await processDueReconciliations(deps, { limit: 25, source: "scheduled" });
    const second = await processDueReconciliations(deps, { limit: 25, source: "scheduled" });
    expect(second.ran).toBe(0);
    const after = await as<{ n: string }>(db, svc, "select count(*) n from payments");
    expect(after[0].n).toBe(before[0].n);
  });

  it("a live lease blocks other workers, and an expired lease (crashed worker) is taken over", async () => {
    fresh();
    const { ref } = await executed();
    await makeDue(ref);
    const first = await store.claimReconcile(ref, 60);
    expect(first.claimed).toBe(true);
    expect(await store.claimReconcile(ref, 60)).toMatchObject({ claimed: false, reason: "leased" });
    await db.query("update payments set reconcile_lease_until = now() - interval '1 second' where reference = $1", [ref]);
    expect(await store.claimReconcile(ref, 60)).toMatchObject({ claimed: true });
  });

  it("excludes resolved payments", async () => {
    fresh();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, usdcAfter: "5991920" }));
    const { ref } = await executed();
    await db.query("update payments set next_retry_at = now() - interval '1 second' where reference = $1", [ref]);
    expect(await runReconcileAttempt(deps, ref, "scheduled")).toMatchObject({ ran: false, skipped: "not_eligible" });
    expect((await store.listDueReconciliations(100)).map((r) => r.reference)).not.toContain(ref);
    expect(await runReconcileAttempt(deps, "pay_does_not_exist", "scheduled")).toMatchObject({ ran: false, skipped: "not_found" });
  });
});

describe("permanent failures and exhaustion", () => {
  it("a verification mismatch goes to Requires Review and is not retried", async () => {
    fresh();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, recipient: addr(99), usdcAfter: "5991920" }));
    const { ref } = await executed();
    const p = await row(ref);
    expect(p.payment_status).toBe("requires_review");
    expect(p).toMatchObject({ reconcile_state: "review", next_retry_at: null });
    expect(p.verification_status).not.toBe("verified");
    expect((await attempts(ref))[0]).toMatchObject({ retryable: false });
    expect((await store.listDueReconciliations(100)).map((r) => r.reference)).not.toContain(ref);
  });

  it("a transaction that failed on chain is final, not retried", async () => {
    fresh();
    rpc.finalize(SIG, await finalizedTx({ signature: SIG, err: { InstructionError: [0, "Custom"] } }));
    const { ref } = await executed();
    expect(await row(ref)).toMatchObject({ payment_status: "failed", reconcile_state: "resolved", next_retry_at: null });
  });

  it("unresolved after the retry limit becomes Requires Review with a recorded reason", async () => {
    fresh();
    const { ref } = await executed();
    for (let n = 2; n <= MAX_RECONCILE_ATTEMPTS; n++) {
      await makeDue(ref);
      await runReconcileAttempt(deps, ref, "scheduled");
    }
    const p = await row(ref);
    expect(p).toMatchObject({ payment_status: "requires_review", failure_code: "reconcile_exhausted", reconcile_state: "review", next_retry_at: null });
    expect(p.reconcile_attempts).toBe(MAX_RECONCILE_ATTEMPTS);
    const log = await attempts(ref);
    expect(log).toHaveLength(MAX_RECONCILE_ATTEMPTS);
    expect(log.at(-1)).toMatchObject({ outcome: "retries_exhausted", retryable: false });
    expect(await runReconcileAttempt(deps, ref, "scheduled")).toMatchObject({ ran: false, skipped: "not_eligible" });
  });

  it("an expired blockhash with no landed transaction fails the payment instead of retrying forever", async () => {
    fresh();
    const { ref } = await executed(new JupiterError("timeout"), () => (rpc.blockhashValid = false));
    expect(await row(ref)).toMatchObject({ payment_status: "failed", failure_code: "not_landed", reconcile_state: "resolved" });
  });
});

describe("attempt log access", () => {
  it("is service role only and append only", async () => {
    fresh();
    const { ref } = await executed();
    await expect(as(db, { role: "authenticated", userId: IDS.payer }, "select * from payment_reconcile_attempts")).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, "select * from payment_reconcile_attempts")).rejects.toThrow(/permission denied/);
    await expect(as(db, svc, "update payment_reconcile_attempts set outcome = 'x'")).rejects.toThrow(/append only/);
    await expect(as(db, svc, "delete from payment_reconcile_attempts")).rejects.toThrow(/append only/);
    for (const fn of ["claim_payment_reconcile('x', 1)", "list_due_payment_reconciliations(5)"]) {
      await expect(as(db, { role: "authenticated", userId: IDS.payer }, `select public.${fn}`)).rejects.toThrow(/permission denied/);
    }
    void ref;
  });
});

describe("scheduled endpoint", () => {
  const SECRET = "s".repeat(32);
  async function route() {
    vi.stubEnv("RECONCILE_SECRET", SECRET);
    vi.stubEnv("CRON_SECRET", "");
    return import("@/app/api/internal/payments/reconcile/route");
  }

  it("rejects missing, wrong and short secrets with 403 before touching anything", async () => {
    const { POST, GET } = await route();
    for (const header of [undefined, "Bearer wrong", `Bearer ${SECRET}x`, SECRET]) {
      const headers = header ? { authorization: header } : undefined;
      expect((await POST(new Request("http://x/api/internal/payments/reconcile", { method: "POST", headers }))).status).toBe(403);
      expect((await GET(new Request("http://x/api/internal/payments/reconcile", { headers }))).status).toBe(403);
    }
    vi.stubEnv("RECONCILE_SECRET", "short");
    const short = await import("@/app/api/internal/payments/reconcile/route");
    expect((await short.POST(new Request("http://x/", { method: "POST", headers: { authorization: "Bearer short" } }))).status).toBe(403);
    vi.unstubAllEnvs();
  });

  it("with the right secret it passes authorization (503 here because no provider is configured)", async () => {
    const { POST } = await route();
    const res = await POST(new Request("http://x/", { method: "POST", headers: { authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ status: "confirmed" }) }));
    expect(res.status).toBe(503);
    vi.unstubAllEnvs();
  });
});
