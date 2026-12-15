import bs58 from "bs58";
import nacl from "tweetnacl";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { PaymentStore } from "@/lib/payments/store";
import { createRefund, submitSignedRefund, type RefundDeps } from "@/lib/refunds/service";
import { RefundStore } from "@/lib/refunds/store";
import { RpcError } from "@/lib/solana/rpc";
import { attachEmbeddedSignature, planEmbeddedSigning } from "@/lib/wallet/embedded-tx";
import { PAYER, OTHER, RECIPIENT, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";
import { createDb } from "./db-harness";
import { FakeRpc, IDS, newPayment, pgliteRpc, seedInvoice, seedUsers } from "./payments-harness";

/**
 * Embedded wallets sign without sending. The server checks the signed refund against the refund it built and submits it.
 * PGlite with the real migrations. The RPC is a labelled double. No chain, no funds, no Openfort.
 */
let db: PGlite;
let payments: PaymentStore;
let refunds: RefundStore;
let rpc: FakeRpc;
let deps: RefundDeps;
let n = 0;
const merchant = nacl.sign.keyPair();
const MERCHANT = bs58.encode(merchant.publicKey);

/** Links a plain fixture payment to an invoice. The order field guard is switched off for this one update only. */
async function linkInvoice([reference, invoiceId]: [string, string]) {
  await db.exec("alter table payments disable trigger payments_guard");
  await db.query("update payments set invoice_id = $2 where reference = $1", [reference, invoiceId]);
  await db.exec("alter table payments enable trigger payments_guard");
}

beforeAll(async () => {
  db = await createDb();
  payments = new PaymentStore(pgliteRpc(db));
  refunds = new RefundStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
});

function fresh() {
  rpc = new FakeRpc();
  rpc.ataExists = true;
  deps = { refunds, payments, rpc, config: { usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM } };
}

// Ed25519 signatures are deterministic, so refunds with the same message would share a signature. Each test uses its own amount.
async function pending(amountOverride?: bigint) {
  n += 1;
  const amount = amountOverride ?? 1_000_000n + BigInt(n) * 1_000n;
  const reference = `pay_embedded_refund_${n}`;
  await payments.createPayment(newPayment({ reference, payer_wallet_address: PAYER, recipient_wallet_address: MERCHANT }));
  // Refunds exist only for invoice payments. Link the plain fixture payment to an invoice without going through invoice settlement.
  await linkInvoice([reference, await seedInvoice(db, `inv_embedded_refund_${n}`)]);
  await payments.recordSubmission(reference, sigOf(300 + n));
  expect((await payments.settle(reference, 5_000_000n))?.outcome).toBe("settled");
  const r = await createRefund(deps, { merchantUserId: IDS.recipient, paymentReference: reference, amountBaseUnits: amount });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r;
}

const signWith = (k: nacl.SignKeyPair, txB64: string) => {
  const plan = planEmbeddedSigning(txB64, bs58.encode(k.publicKey));
  return attachEmbeddedSignature(plan, bs58.encode(k.publicKey), bs58.encode(nacl.sign.detached(plan.messageBytes, k.secretKey)));
};
const submit = (reference: string, signedTransactionBase64: string, merchantUserId = IDS.recipient) => submitSignedRefund(deps, { reference, merchantUserId, signedTransactionBase64 });

describe("submitSignedRefund (embedded wallet refunds go through the server)", () => {
  it("sends the exact signed transaction from the server and records its signature", async () => {
    fresh();
    const created = await pending();
    const signed = signWith(merchant, created.transaction);
    const out = await submit(created.refund.reference, signed);
    expect(out.ok).toBe(true);
    expect(rpc.sent).toEqual([signed]);
    const row = await refunds.get(created.refund.reference);
    expect(row?.refund.status).toBe("submitted");
    const sentSig = bs58.encode(Buffer.from(signed, "base64").subarray(1, 65));
    expect(row?.refund.transaction_signature).toBe(sentSig);
  });

  it("refuses a signed transaction whose message was changed (other destination or amount) and sends nothing", async () => {
    fresh();
    const a = await pending(2_100_000n);
    const b = await pending(1_100_000n);
    // b's message signed by the merchant, submitted against a's refund
    expect(await submit(a.refund.reference, signWith(merchant, b.transaction))).toMatchObject({ ok: false, status: 400, error: "invalid_transaction" });
    expect(rpc.sent).toEqual([]);
    expect((await refunds.get(a.refund.reference))?.refund.status).toBe("pending");
  });

  it("refuses a signature by anyone but the merchant wallet", async () => {
    fresh();
    const created = await pending();
    const plan = planEmbeddedSigning(created.transaction, MERCHANT);
    const bytes = Buffer.from(plan.bytes);
    bytes.set(nacl.sign.detached(plan.messageBytes, nacl.sign.keyPair().secretKey), plan.signatureOffset);
    expect(await submit(created.refund.reference, bytes.toString("base64"))).toMatchObject({ ok: false, status: 400, error: "invalid_transaction" });
    // and an unsigned transaction
    expect(await submit(created.refund.reference, created.transaction)).toMatchObject({ ok: false, status: 400 });
    expect(rpc.sent).toEqual([]);
  });

  it("another merchant gets not found and nothing is sent", async () => {
    fresh();
    const created = await pending();
    expect(await submit(created.refund.reference, signWith(merchant, created.transaction), IDS.other)).toMatchObject({ ok: false, status: 404 });
    expect(rpc.sent).toEqual([]);
  });

  it("an expired signing window is refused and the refund fails", async () => {
    fresh();
    const created = await pending();
    const late = { ...deps, now: () => Date.now() + 10 * 60 * 1000 };
    const out = await submitSignedRefund(late, { reference: created.refund.reference, merchantUserId: IDS.recipient, signedTransactionBase64: signWith(merchant, created.transaction) });
    expect(out).toMatchObject({ ok: false, status: 409, error: "order_expired" });
    expect(rpc.sent).toEqual([]);
    expect((await refunds.get(created.refund.reference))?.refund.status).toBe("failed");
  });

  it("a second submission of an already submitted refund sends nothing more", async () => {
    fresh();
    const created = await pending();
    const signed = signWith(merchant, created.transaction);
    await submit(created.refund.reference, signed);
    await submit(created.refund.reference, signed);
    expect(rpc.sent).toHaveLength(1);
  });

  it("a failed send is reported, the refund stays tracked and is never marked refunded", async () => {
    fresh();
    const created = await pending();
    rpc.sendError = new RpcError("unavailable");
    const out = await submit(created.refund.reference, signWith(merchant, created.transaction));
    expect(out).toMatchObject({ ok: false, status: 502, error: "send_failed" });
    expect((await refunds.get(created.refund.reference))?.refund.status).toBe("submitted");
  });

  it("the route is limited to embedded wallets and the client sends only the signed transaction (source check)", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/app/api/refunds/[reference]/submit-signed/route.ts", "utf8");
    expect(route).toContain('(await walletKindFor(user.id)) !== "embedded"');
    expect(route).toContain("submitSignedRefundSchema");
    const panel = readFileSync("src/features/refunds/refund-panel.tsx", "utf8");
    expect(panel).toContain("/submit-signed");
    expect(panel).not.toMatch(/signAndSendWithEmbedded|signAndSendTransaction\(.*embedded/);
  });
});
