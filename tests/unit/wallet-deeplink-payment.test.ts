import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { createFlowStore, type StorageLike } from "@/features/wallet/deeplink/flow-store";
import { pickerActions } from "@/features/wallet/deeplink/picker-actions";
import {
  base58ToBase64Transaction,
  base64ToBase58Transaction,
  completePayment,
  completeRefund,
  MAX_DEEPLINK_URL_LENGTH,
  preparePayment,
  prepareRefund,
  urlWithinLimit,
  type PostAny,
} from "@/features/wallet/deeplink/payment-flows";
import { processReturn } from "@/features/wallet/deeplink/return-handler";
import { startDeeplinkFlow } from "@/features/wallet/deeplink/start-flow";
import { SUPPORTED_WALLETS } from "@/features/wallet/supported-wallets";

const ORIGIN = "https://paydeck.example";
const REF = "pay_" + "a".repeat(24);
const REFUND_REF = "ref_" + "b".repeat(24);

function memoryStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

function fakeWallet() {
  const box = nacl.box.keyPair();
  const sign = nacl.sign.keyPair();
  const encrypt = (dappPub: string, body: unknown) => {
    const shared = nacl.box.before(bs58.decode(dappPub), box.secretKey);
    const nonce = nacl.randomBytes(24);
    const data = nacl.box.after(new TextEncoder().encode(JSON.stringify(body)), nonce, shared);
    return { nonce: bs58.encode(nonce), data: bs58.encode(data) };
  };
  return { box, address: bs58.encode(sign.publicKey), encrypt, encKey: bs58.encode(box.publicKey), sharedFor: (dappPub: string) => nacl.box.before(bs58.decode(dappPub), box.secretKey) };
}

const flowIdOf = (url: string) => new URL(new URL(url).searchParams.get("redirect_link")!).searchParams.get("pd_flow")!;
const TX_BYTES = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 256);
const TX_B64 = Buffer.from(TX_BYTES).toString("base64");

const payContext = { orderUrl: "/api/invoices/abc/order", target: { invoice: "abc" }, guest: true, inputMint: "So11111111111111111111111111111111111111112", inputAmountBaseUnits: "1000" };

function setup(walletId: string, purpose: "pay" | "refund", context: Record<string, unknown>) {
  const store = createFlowStore({ storage: memoryStorage() });
  const w = fakeWallet();
  const connectUrl = startDeeplinkFlow({ store, walletId, purpose, returnPath: "/pay/abc", origin: ORIGIN, context });
  const dappPub = new URL(connectUrl).searchParams.get("dapp_encryption_public_key")!;
  const keyParam = SUPPORTED_WALLETS.find((s) => s.id === walletId)!.deeplink!.walletKeyParam;
  const connect = (address = w.address) => {
    const e = w.encrypt(dappPub, { public_key: address, session: "sess" });
    const outcome = processReturn({ search: `?${keyParam}=${w.encKey}&nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(connectUrl)}`, origin: ORIGIN, store });
    if (outcome.kind !== "connected") throw new Error(outcome.kind);
    return outcome;
  };
  return { store, w, dappPub, connect };
}

function recorder(respond: (path: string) => { ok: boolean; data: Record<string, unknown> }) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const post: PostAny = async (path, body) => {
    calls.push({ path, body: body as Record<string, unknown> });
    return respond(path);
  };
  return { calls, post };
}

const orderOk = (payer: string) => ({ ok: true, data: { payment: { reference: REF }, transaction: TX_B64, requestId: "req-1", payerWallet: payer } });

describe("transaction encoding", () => {
  it("round trips base64 <-> base58", () => {
    const b58 = base64ToBase58Transaction(TX_B64);
    expect(bs58.decode(b58)).toEqual(TX_BYTES);
    expect(base58ToBase64Transaction(b58)).toBe(TX_B64);
  });
  it("rejects malformed base64", () => {
    expect(() => base64ToBase58Transaction("not base64!")).toThrow();
  });
});

describe("URL length guard", () => {
  it("accepts up to the documented constant and rejects above it", () => {
    expect(MAX_DEEPLINK_URL_LENGTH).toBe(4096);
    expect(urlWithinLimit("x".repeat(4096))).toBe(true);
    expect(urlWithinLimit("x".repeat(4097))).toBe(false);
    expect(urlWithinLimit("x".repeat(11), 10)).toBe(false);
  });
});

describe("pay by signTransaction deeplink", () => {
  it("an invoice order from the app return flow carries no amount: the server calculates it", async () => {
    const { inputAmountBaseUnits: omitted, ...invoiceContext } = payContext;
    void omitted;
    const s = setup("phantom", "pay", { ...invoiceContext, guest: false });
    const { calls, post } = recorder(() => orderOk(s.w.address));
    const prepared = await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
    expect(prepared.kind).toBe("ready");
    expect(calls[0].body).not.toHaveProperty("inputAmountBaseUnits");
    expect(calls[0].body).toMatchObject({ inputMint: payContext.inputMint });
  });

  it("the return flow's order names the wallet it signs with, for an account payer only", async () => {
    for (const id of ["phantom", "solflare"]) {
      const s = setup(id, "pay", { ...payContext, guest: false });
      const { calls, post } = recorder(() => orderOk(s.w.address));
      await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
      expect(calls[0].body).toMatchObject({ signingWallet: id });
    }
    const g = setup("phantom", "pay", { ...payContext, guest: true });
    const rec = recorder(() => orderOk(g.w.address));
    await preparePayment({ outcome: g.connect(), store: g.store, post: rec.post, origin: ORIGIN });
    expect(rec.calls[0].body).not.toHaveProperty("signingWallet");
  });

  it("signs and submits the return flow's own order, never the review order's reference or request id", async () => {
    // The checkout page made a review order first. If its identifiers ever reached the stored context they must not be used.
    const stale = { reference: "pay_" + "c".repeat(24), requestId: "review-req", executeKey: "stale-key" };
    const s = setup("phantom", "pay", { ...payContext, ...stale });
    const { calls, post } = recorder(() => orderOk(s.w.address));
    const prepared = await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
    if (prepared.kind !== "ready") throw new Error(prepared.kind);
    const e = s.w.encrypt(s.dappPub, { transaction: bs58.encode(TX_BYTES) });
    const outcome = processReturn({ search: `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(prepared.url)}`, origin: ORIGIN, store: s.store });
    if (outcome.kind !== "signed-transaction") throw new Error(outcome.kind);
    await completePayment({ outcome, post });
    expect(calls[1].body).toMatchObject({ reference: REF, requestId: "req-1" });
    expect(calls[1].body.idempotencyKey).not.toBe("stale-key");
  });

  for (const id of ["phantom", "solflare", "backpack"]) {
    it(`${id}: order, signTransaction payload, execute with base64`, async () => {
      const s = setup(id, "pay", payContext);
      const { calls, post } = recorder((p) => (p.endsWith("/execute") ? { ok: true, data: { payment: { status: "submitted" } } } : orderOk(s.w.address)));
      const prepared = await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
      expect(prepared.kind).toBe("ready");
      if (prepared.kind !== "ready") return;
      // Same order endpoint and body shape as checkout.tsx, payerWallet = connected address.
      expect(calls[0].path).toBe("/api/invoices/abc/order");
      expect(calls[0].body).toMatchObject({ invoice: "abc", payerWallet: s.w.address, inputMint: payContext.inputMint, inputAmountBaseUnits: "1000" });
      const url = new URL(prepared.url);
      expect(url.pathname.endsWith("/signTransaction")).toBe(true);
      expect(prepared.url).not.toMatch(/secret/i);
      // The wallet decrypts the request: transaction is base58 of the server bytes.
      const q = url.searchParams;
      const opened = nacl.box.open.after(bs58.decode(q.get("payload")!), bs58.decode(q.get("nonce")!), s.w.sharedFor(s.dappPub))!;
      const req = JSON.parse(new TextDecoder().decode(opened)) as { transaction: string; session: string };
      expect(bs58.decode(req.transaction)).toEqual(TX_BYTES);
      expect(req.session).toBe("sess");
      // The wallet signs (here: returns the bytes) and the page posts base64 to the existing execute endpoint.
      const e = s.w.encrypt(s.dappPub, { transaction: bs58.encode(TX_BYTES) });
      const outcome = processReturn({ search: `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(prepared.url)}`, origin: ORIGIN, store: s.store });
      expect(outcome.kind).toBe("signed-transaction");
      if (outcome.kind !== "signed-transaction") return;
      const done = await completePayment({ outcome, post });
      expect(done.kind).toBe("done");
      expect(calls[1].path).toBe("/api/payments/execute");
      expect(calls[1].body).toMatchObject({ reference: REF, requestId: "req-1", signedTransaction: TX_B64 });
      expect(typeof calls[1].body.idempotencyKey).toBe("string");
      expect(s.store.hasActive()).toBe(false);
    });
  }

  it("account checkout: a payer other than the connected wallet stops before a deeplink exists", async () => {
    const s = setup("phantom", "pay", { ...payContext, guest: false });
    const { calls, post } = recorder(() => orderOk(fakeWallet().address));
    const prepared = await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
    expect(prepared).toEqual({ kind: "error", message: "Connect the wallet linked to your Paydeck account to pay." });
    expect(calls[0].body).not.toHaveProperty("payerWallet");
    expect(s.store.hasActive()).toBe(false);
  });

  it("falls back when the URL is too long and leaves no active flow", async () => {
    const s = setup("phantom", "pay", payContext);
    const { post } = recorder(() => orderOk(s.w.address));
    const prepared = await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN, maxUrlLength: 200 });
    expect(prepared.kind).toBe("too-long");
    if (prepared.kind === "too-long") expect(prepared.message).toContain("Open Paydeck inside the Phantom app");
    expect(s.store.hasActive()).toBe(false);
  });

  it("rejects an order url outside /api/", async () => {
    const s = setup("phantom", "pay", { ...payContext, orderUrl: "/evil" });
    const { calls, post } = recorder(() => orderOk(s.w.address));
    expect((await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN })).kind).toBe("error");
    expect(calls).toHaveLength(0);
  });

  it("a server error message is passed through and no deeplink is built", async () => {
    const s = setup("phantom", "pay", payContext);
    const { post } = recorder(() => ({ ok: false, data: { message: "Quote unavailable" } }));
    expect(await preparePayment({ outcome: s.connect(), store: s.store, post, origin: ORIGIN })).toEqual({ kind: "error", message: "Quote unavailable" });
  });
});

const refundOk = (signer: string) => ({ ok: true, data: { refund: { reference: REFUND_REF }, transaction: TX_B64, signerWallet: signer } });

describe("refund by signAndSendTransaction deeplink", () => {
  for (const id of ["solflare", "backpack"]) {
    it(`${id}: signAndSend payload then verify with the signature`, async () => {
      const s = setup(id, "refund", { paymentReference: REF, full: true });
      const { calls, post } = recorder((p) => (p === "/api/refunds" ? refundOk(s.w.address) : { ok: true, data: { refund: { status: "confirming" } } }));
      const prepared = await prepareRefund({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
      expect(prepared.kind).toBe("ready");
      if (prepared.kind !== "ready") return;
      expect(calls[0]).toEqual({ path: "/api/refunds", body: { paymentReference: REF, full: true } });
      expect(new URL(prepared.url).pathname.endsWith("/signAndSendTransaction")).toBe(true);
      const q = new URL(prepared.url).searchParams;
      const opened = nacl.box.open.after(bs58.decode(q.get("payload")!), bs58.decode(q.get("nonce")!), s.w.sharedFor(s.dappPub))!;
      expect(bs58.decode((JSON.parse(new TextDecoder().decode(opened)) as { transaction: string }).transaction)).toEqual(TX_BYTES);
      const signature = bs58.encode(nacl.randomBytes(64));
      const e = s.w.encrypt(s.dappPub, { signature });
      const outcome = processReturn({ search: `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(prepared.url)}`, origin: ORIGIN, store: s.store });
      expect(outcome).toMatchObject({ kind: "sent", signature });
      if (outcome.kind !== "sent") return;
      expect((await completeRefund({ outcome, post })).kind).toBe("done");
      expect(calls[1]).toEqual({ path: `/api/refunds/${REFUND_REF}/verify`, body: { signature } });
    });
  }

  it("signer mismatch is rejected before any deeplink is built", async () => {
    const s = setup("solflare", "refund", { paymentReference: REF, full: true });
    const { post } = recorder(() => refundOk(fakeWallet().address));
    const prepared = await prepareRefund({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
    expect(prepared.kind).toBe("error");
    if (prepared.kind === "error") expect(prepared.message).toContain("Nothing was sent");
    expect(s.store.hasActive()).toBe(false);
  });

  it("Phantom is refused with an actionable message and the server is never asked to create a refund", async () => {
    const s = setup("phantom", "refund", { paymentReference: REF, full: true });
    const { calls, post } = recorder(() => refundOk(s.w.address));
    const prepared = await prepareRefund({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
    expect(prepared.kind).toBe("error");
    if (prepared.kind === "error") expect(prepared.message).toContain("cannot send-and-sign");
    expect(calls).toHaveLength(0);
  });

  it("a response encrypted for another keypair is rejected on the sign-send step", async () => {
    const s = setup("solflare", "refund", { paymentReference: REF, full: true });
    const { post } = recorder(() => refundOk(s.w.address));
    const prepared = await prepareRefund({ outcome: s.connect(), store: s.store, post, origin: ORIGIN });
    if (prepared.kind !== "ready") throw new Error("not ready");
    const e = fakeWallet().encrypt(bs58.encode(nacl.box.keyPair().publicKey), { signature: bs58.encode(nacl.randomBytes(64)) });
    expect(processReturn({ search: `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(prepared.url)}`, origin: ORIGIN, store: s.store }).kind).toBe("invalid");
  });
});

describe("picker actions for refunds", () => {
  const mobile = { mobile: true, location: { origin: ORIGIN, pathname: "/app/pay", search: "" } };
  const by = (id: string) => SUPPORTED_WALLETS.find((w) => w.id === id)!;
  it("offers the app button for Solflare and Backpack, not Phantom, when send-and-sign is required", () => {
    expect(pickerActions(by("solflare"), mobile, true, true).deeplink).not.toBeNull();
    expect(pickerActions(by("backpack"), mobile, true, true).deeplink).not.toBeNull();
    const phantom = pickerActions(by("phantom"), mobile, true, true);
    expect(phantom.deeplink).toBeNull();
    expect(phantom.note).toContain("cannot send-and-sign");
    expect(pickerActions(by("phantom"), mobile, true, false).deeplink).not.toBeNull();
  });
});
