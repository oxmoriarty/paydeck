import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { createFlowStore, type StorageLike } from "@/features/wallet/deeplink/flow-store";
import { pickerActions } from "@/features/wallet/deeplink/picker-actions";
import { completeSign, createProofStash, MESSAGES, prepareSign, processReturn, type PostJson } from "@/features/wallet/deeplink/return-handler";
import { startDeeplinkFlow } from "@/features/wallet/deeplink/start-flow";
import { canonicalOffchainBytes } from "@/lib/solana/siws";
import { SUPPORTED_WALLETS } from "@/features/wallet/supported-wallets";

const ORIGIN = "https://paydeck.example";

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

/** Plays the wallet app: owns an x25519 key for encryption and an ed25519 key for the user's address. */
function fakeWallet() {
  const box = nacl.box.keyPair();
  const sign = nacl.sign.keyPair();
  const address = bs58.encode(sign.publicKey);
  const encrypt = (dappPub: string, body: unknown) => {
    const shared = nacl.box.before(bs58.decode(dappPub), box.secretKey);
    const nonce = nacl.randomBytes(24);
    const data = nacl.box.after(new TextEncoder().encode(JSON.stringify(body)), nonce, shared);
    return { nonce: bs58.encode(nonce), data: bs58.encode(data) };
  };
  return { box, sign, address, encrypt, encKey: bs58.encode(box.publicKey) };
}

function flowIdOf(url: string): string {
  return new URL(new URL(url).searchParams.get("redirect_link")!).searchParams.get("pd_flow")!;
}

function setup(purpose: "login" | "link" | "replace-old" | "replace-new" | "recover" = "login", walletId = "phantom") {
  const storage = memoryStorage();
  const store = createFlowStore({ storage });
  const stash = createProofStash(storage);
  const w = fakeWallet();
  const connectUrl = startDeeplinkFlow({ store, walletId, purpose, returnPath: "/app/settings", origin: ORIGIN });
  const dappPub = new URL(connectUrl).searchParams.get("dapp_encryption_public_key")!;
  const keyParam = SUPPORTED_WALLETS.find((s) => s.id === walletId)!.deeplink!.walletKeyParam;
  const connectReturn = (overrides: { address?: string } = {}) => {
    const e = w.encrypt(dappPub, { public_key: overrides.address ?? w.address, session: "sess-1" });
    return `?${keyParam}=${w.encKey}&nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(connectUrl)}`;
  };
  return { storage, store, stash, w, connectUrl, dappPub, connectReturn };
}

const challenge = { challengeId: "11111111-1111-4111-8111-111111111111", nonce: "n".repeat(24), message: "paydeck.example wants you to sign in" };

function poster(calls: { path: string; body: unknown }[], respond: (path: string) => { ok: boolean; data: Record<string, string> } = (p) => (p === "/api/wallet/challenge" ? { ok: true, data: challenge } : { ok: true, data: { message: "Recovery requested." } })): PostJson {
  return async (path, body) => {
    calls.push({ path, body });
    return respond(path);
  };
}

async function toSigned(s: ReturnType<typeof setup>, calls: { path: string; body: unknown }[], wrap = false) {
  const outcome = processReturn({ search: s.connectReturn(), origin: ORIGIN, store: s.store });
  if (outcome.kind !== "connected") throw new Error(`unexpected ${outcome.kind}`);
  const prepared = await prepareSign({ outcome, store: s.store, post: poster(calls), origin: ORIGIN });
  if (prepared.kind !== "ready") throw new Error("not ready");
  const q = new URL(prepared.url).searchParams;
  // The wallet decrypts the signMessage request, signs and answers.
  const shared = nacl.box.before(bs58.decode(s.dappPub), s.w.box.secretKey);
  const opened = nacl.box.open.after(bs58.decode(q.get("payload")!), bs58.decode(q.get("nonce")!), shared)!;
  const req = JSON.parse(new TextDecoder().decode(opened)) as { message: string; session: string; display: string };
  const messageBytes = bs58.decode(req.message);
  const signature = bs58.encode(nacl.sign.detached(wrap ? canonicalOffchainBytes(challenge.message, s.w.address)! : messageBytes, s.w.sign.secretKey));
  const e = s.w.encrypt(s.dappPub, { signature });
  return { prepared, req, signature, signReturn: `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(prepared.url)}` };
}

describe("return handling", () => {
  it("connect then sign completes login through the existing endpoints", async () => {
    const s = setup("login");
    const calls: { path: string; body: unknown }[] = [];
    const t = await toSigned(s, calls);
    expect(t.req.display).toBe("utf8");
    expect(t.req.session).toBe("sess-1");
    expect(new TextDecoder().decode(bs58.decode(t.req.message))).toBe(challenge.message);
    expect(calls[0]).toEqual({ path: "/api/wallet/challenge", body: { walletAddress: s.w.address, purpose: "login" } });
    // The signMessage redirect carries only the opaque flow id.
    const redirect = new URL(new URL(t.prepared.url).searchParams.get("redirect_link")!);
    expect([...redirect.searchParams.keys()]).toEqual(["pd_flow"]);

    const outcome = processReturn({ search: t.signReturn, origin: ORIGIN, store: s.store });
    expect(outcome.kind).toBe("signed");
    if (outcome.kind !== "signed") return;
    const done = await completeSign({ outcome, post: poster(calls), stash: s.stash });
    expect(done).toEqual({ kind: "done", returnPath: "/app/settings" });
    expect(calls[1]).toEqual({
      path: "/api/wallet/verify",
      body: { walletAddress: s.w.address, challengeId: challenge.challengeId, nonce: challenge.nonce, signature: t.signature },
    });
    expect(s.store.hasActive()).toBe(false);
  });

  it("sign-in completes when the wallet wrapped the message in the off-chain header", async () => {
    const s = setup("login");
    const calls: { path: string; body: unknown }[] = [];
    const t = await toSigned(s, calls, true);
    const outcome = processReturn({ search: t.signReturn, origin: ORIGIN, store: s.store });
    expect(outcome.kind).toBe("signed");
    if (outcome.kind !== "signed") return;
    expect(await completeSign({ outcome, post: poster(calls), stash: s.stash })).toEqual({ kind: "done", returnPath: "/app/settings" });
  });

  it("a signature over some other message is still refused", async () => {
    const s = setup("login");
    const t = await toSigned(s, []);
    const other = bs58.encode(nacl.sign.detached(new TextEncoder().encode("something else"), s.w.sign.secretKey));
    const e = s.w.encrypt(s.dappPub, { signature: other });
    const outcome = processReturn({ search: `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(t.prepared.url)}`, origin: ORIGIN, store: s.store });
    expect(outcome.kind).toBe("invalid");
  });

  it("the same pd_flow cannot be replayed", () => {
    const s = setup();
    const search = s.connectReturn();
    expect(processReturn({ search, origin: ORIGIN, store: s.store }).kind).toBe("connected");
    expect(processReturn({ search, origin: ORIGIN, store: s.store }).kind).toBe("expired");
  });

  it("an unknown pd_flow does nothing", () => {
    const s = setup();
    const search = s.connectReturn().replace(/pd_flow=\w+/, "pd_flow=" + "1".repeat(22));
    expect(processReturn({ search, origin: ORIGIN, store: s.store }).kind).toBe("expired");
    expect(s.store.hasActive()).toBe(true);
  });

  it("a response encrypted for a different keypair fails", () => {
    const s = setup();
    const other = nacl.box.keyPair();
    const stranger = fakeWallet();
    const e = stranger.encrypt(bs58.encode(other.publicKey), { public_key: s.w.address, session: "x" });
    const search = `?phantom_encryption_public_key=${stranger.encKey}&nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(s.connectUrl)}`;
    expect(processReturn({ search, origin: ORIGIN, store: s.store }).kind).toBe("invalid");
  });

  it("rejects a flow created for another origin", () => {
    const s = setup();
    expect(processReturn({ search: s.connectReturn(), origin: "https://evil.example", store: s.store }).kind).toBe("invalid");
  });

  it("rejects the wrong wallet key parameter name", () => {
    const s = setup("login", "phantom");
    const search = s.connectReturn().replace("phantom_encryption_public_key", "solflare_encryption_public_key");
    expect(processReturn({ search, origin: ORIGIN, store: s.store }).kind).toBe("invalid");
  });

  it("maps 4001 to cancelled and other errors to a generic message without raw wallet text", () => {
    const a = setup();
    const cancelled = processReturn({ search: `?errorCode=4001&errorMessage=User%20rejected&pd_flow=${flowIdOf(a.connectUrl)}`, origin: ORIGIN, store: a.store });
    expect(cancelled).toEqual({ kind: "cancelled", returnPath: "/app/settings" });
    const b = setup();
    const err = processReturn({ search: `?errorCode=-32603&errorMessage=%3Cscript%3E&pd_flow=${flowIdOf(b.connectUrl)}`, origin: ORIGIN, store: b.store });
    expect(err).toEqual({ kind: "wallet-error", returnPath: "/app/settings" });
    expect(JSON.stringify(err)).not.toContain("script");
    expect(MESSAGES.cancelled).toBe("You cancelled in your wallet.");
    expect(MESSAGES.expired).toBe("This wallet link expired. Start again.");
  });

  it("reports none for a bare visit and invalid for params without a flow", () => {
    const s = setup();
    expect(processReturn({ search: "", origin: ORIGIN, store: s.store }).kind).toBe("none");
    expect(processReturn({ search: "?nonce=a&data=b", origin: ORIGIN, store: s.store }).kind).toBe("invalid");
    expect(s.store.hasActive()).toBe(true);
  });

  it("fails when the signer address differs from the challenge address", async () => {
    const s = setup();
    const calls: { path: string; body: unknown }[] = [];
    const outcome = processReturn({ search: s.connectReturn(), origin: ORIGIN, store: s.store });
    if (outcome.kind !== "connected") throw new Error("x");
    const prepared = await prepareSign({ outcome, store: s.store, post: poster(calls), origin: ORIGIN });
    if (prepared.kind !== "ready") throw new Error("x");
    // A different key signs the challenge message.
    const impostor = nacl.sign.keyPair();
    const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(challenge.message), impostor.secretKey));
    const e = s.w.encrypt(s.dappPub, { signature });
    const search = `?nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(prepared.url)}`;
    expect(processReturn({ search, origin: ORIGIN, store: s.store }).kind).toBe("invalid");
  });

  it("surfaces a challenge failure without rotating the flow", async () => {
    const s = setup();
    const outcome = processReturn({ search: s.connectReturn(), origin: ORIGIN, store: s.store });
    if (outcome.kind !== "connected") throw new Error("x");
    const r = await prepareSign({ outcome, store: s.store, post: poster([], () => ({ ok: false, data: { message: "Too many attempts" } })), origin: ORIGIN });
    expect(r).toEqual({ kind: "error", message: "Too many attempts" });
    expect(s.store.hasActive()).toBe(false);
  });

  it("returns an error and leaves no record when the sign URL cannot be built", async () => {
    const s = setup();
    const outcome = processReturn({ search: s.connectReturn(), origin: ORIGIN, store: s.store });
    if (outcome.kind !== "connected") throw new Error("x");
    const r = await prepareSign({ outcome, store: s.store, post: poster([]), origin: "http://insecure.example", nodeEnv: "production" });
    expect(r).toEqual({ kind: "error", message: MESSAGES.generic });
    expect(s.store.hasActive()).toBe(false);
    expect(s.storage.length).toBe(0);
  });

  it("clearAll plus stash clear (Cancel, sign out) removes secrets and the replace proof", () => {
    const s = setup();
    s.stash.put({ challengeId: "c", nonce: "n", signature: "s" });
    expect(s.storage.length).toBeGreaterThan(1);
    s.store.clearAll();
    s.stash.clear();
    expect(s.storage.length).toBe(0);
  });

  it("purgeExpired drops an expired flow record and an expired stash", () => {
    let t = 1_000_000;
    const storage = memoryStorage();
    const store = createFlowStore({ storage, now: () => t });
    const stash = createProofStash(storage, () => t);
    store.create({ walletId: "phantom", purpose: "login", step: "connect", origin: ORIGIN, returnPath: "/app" });
    stash.put({ challengeId: "c", nonce: "n", signature: "s" });
    t += 11 * 60 * 1000;
    store.purgeExpired();
    stash.purgeExpired();
    expect(storage.length).toBe(0);
  });

  it("link sends walletName; recover posts the recovery request", async () => {
    for (const [purpose, path] of [["link", "/api/wallet/verify"], ["recover", "/api/wallet/recovery/request"]] as const) {
      const s = setup(purpose);
      const calls: { path: string; body: unknown }[] = [];
      const t = await toSigned(s, calls);
      expect(calls[0].body).toMatchObject({ purpose: purpose === "link" ? "signup" : "wallet-recovery" });
      const outcome = processReturn({ search: t.signReturn, origin: ORIGIN, store: s.store });
      if (outcome.kind !== "signed") throw new Error("x");
      const done = await completeSign({ outcome, post: poster(calls), stash: s.stash });
      expect(done.kind).toBe("done");
      expect(calls[1].path).toBe(path);
      if (purpose === "link") expect(calls[1].body).toMatchObject({ walletName: "Phantom" });
    }
  });

  it("replace chains two flows and posts both proofs once", async () => {
    const s = setup("replace-old");
    const calls: { path: string; body: unknown }[] = [];
    const t = await toSigned(s, calls);
    const outcome = processReturn({ search: t.signReturn, origin: ORIGIN, store: s.store });
    if (outcome.kind !== "signed") throw new Error("x");
    const first = await completeSign({ outcome, post: poster(calls), stash: s.stash });
    expect(first).toMatchObject({ kind: "done", notice: expect.stringContaining("Step 1 of 2") });
    expect(calls.map((c) => c.path)).toEqual(["/api/wallet/challenge"]); // nothing sent to the server yet
    expect(s.stash.peek()?.signature).toBe(t.signature);

    // Second flow for the new wallet (a separate flow, here the same fake wallet app).
    const store2 = s.store;
    const w2 = fakeWallet();
    const url2 = startDeeplinkFlow({ store: store2, walletId: "phantom", purpose: "replace-new", returnPath: "/app/settings", origin: ORIGIN });
    const dapp2 = new URL(url2).searchParams.get("dapp_encryption_public_key")!;
    const e = w2.encrypt(dapp2, { public_key: w2.address, session: "s2" });
    const c2 = processReturn({ search: `?phantom_encryption_public_key=${w2.encKey}&nonce=${e.nonce}&data=${e.data}&pd_flow=${flowIdOf(url2)}`, origin: ORIGIN, store: store2 });
    if (c2.kind !== "connected") throw new Error("x");
    const p2 = await prepareSign({ outcome: c2, store: store2, post: poster(calls), origin: ORIGIN });
    if (p2.kind !== "ready") throw new Error("x");
    const sig2 = bs58.encode(nacl.sign.detached(new TextEncoder().encode(challenge.message), w2.sign.secretKey));
    const e2 = w2.encrypt(dapp2, { signature: sig2 });
    const o2 = processReturn({ search: `?nonce=${e2.nonce}&data=${e2.data}&pd_flow=${flowIdOf(p2.url)}`, origin: ORIGIN, store: store2 });
    if (o2.kind !== "signed") throw new Error("x");
    const done = await completeSign({ outcome: o2, post: poster(calls), stash: s.stash });
    expect(done).toMatchObject({ kind: "done", notice: "Your wallet was replaced." });
    const replace = calls.find((c) => c.path === "/api/wallet/replace")!;
    expect(replace.body).toMatchObject({ newWalletAddress: w2.address, old: { signature: t.signature }, new: { signature: sig2 } });
    expect(s.stash.peek()).toBeNull();
  });

  it("replace-new without a first signature fails and sends nothing", async () => {
    const s = setup("replace-new");
    const calls: { path: string; body: unknown }[] = [];
    const t = await toSigned(s, calls);
    const outcome = processReturn({ search: t.signReturn, origin: ORIGIN, store: s.store });
    if (outcome.kind !== "signed") throw new Error("x");
    const done = await completeSign({ outcome, post: poster(calls), stash: s.stash });
    expect(done.kind).toBe("error");
    expect(calls.some((c) => c.path === "/api/wallet/replace")).toBe(false);
  });

  it("the proof stash expires and is single use", () => {
    let t = 0;
    const stash = createProofStash(memoryStorage(), () => t);
    stash.put({ challengeId: "c", nonce: "n", signature: "s" });
    expect(stash.take()?.signature).toBe("s");
    expect(stash.take()).toBeNull();
    stash.put({ challengeId: "c", nonce: "n", signature: "s" });
    t += 11 * 60 * 1000;
    expect(stash.peek()).toBeNull();
  });

  it("a stash belonging to another user (or to nobody) is discarded for the signed in user", () => {
    const storage = memoryStorage();
    const stash = createProofStash(storage);
    const proof = { challengeId: "c", nonce: "n", signature: "s" };
    stash.put(proof, "user-a");
    expect(stash.peek("user-b")).toBeNull();
    expect(storage.length).toBe(0); // discarded, not just hidden
    stash.put(proof, "user-a");
    expect(stash.take("user-a")?.signature).toBe("s");
    stash.put(proof); // unbound
    expect(stash.take("user-a")).toBeNull();
  });

  it("replace-new refuses a first signature collected by a different user", async () => {
    const s = setup("replace-new");
    const calls: { path: string; body: unknown }[] = [];
    const t = await toSigned(s, calls);
    s.stash.put({ challengeId: "c", nonce: "n", signature: "s" }, "user-a");
    const outcome = processReturn({ search: t.signReturn, origin: ORIGIN, store: s.store });
    if (outcome.kind !== "signed") throw new Error("x");
    outcome.flow.context = { ...outcome.flow.context, ownerId: "user-b" };
    expect((await completeSign({ outcome, post: poster(calls), stash: s.stash })).kind).toBe("error");
    expect(calls.some((c) => c.path === "/api/wallet/replace")).toBe(false);
    expect(s.stash.peek()).toBeNull();
  });

  it("never puts secrets in the connect URL", () => {
    const s = setup();
    const rec = JSON.parse((s.storage.getItem(s.storage.key(0)!))!) as { dappSecretKey: string };
    expect(s.connectUrl).not.toContain(rec.dappSecretKey);
  });
});

describe("picker actions", () => {
  const mobile = { mobile: true, location: { origin: ORIGIN, pathname: "/login", search: "" } };
  const desktop = { ...mobile, mobile: false };
  const by = (id: string) => SUPPORTED_WALLETS.find((w) => w.id === id)!;

  it("offers Connect with app plus an open-inside link for Phantom, Solflare and Backpack on mobile", () => {
    for (const id of ["phantom", "solflare", "backpack"]) {
      const a = pickerActions(by(id), mobile, true);
      expect(a.deeplink?.label).toBe(`Connect with ${by(id).displayName} app`);
      expect(a.link.label).toBe(`Open Paydeck inside ${by(id).displayName} app instead`);
      expect(a.note).toBeNull();
    }
  });

  it("keeps open-in-app or install links and says they cannot return for Jupiter and Trust", () => {
    for (const id of ["jupiter", "trust"]) {
      const a = pickerActions(by(id), mobile, true);
      expect(a.deeplink).toBeNull();
      expect(a.link.label).toBe(`Get ${by(id).displayName}`);
      expect(a.note).toContain("cannot return you to your browser");
    }
  });

  it("offers no deeplink on desktop or when the caller does not support it", () => {
    expect(pickerActions(by("phantom"), desktop, true).deeplink).toBeNull();
    expect(pickerActions(by("phantom"), mobile, false).deeplink).toBeNull();
    expect(pickerActions(by("phantom"), mobile, false).link.label).toBe("Open in Phantom app");
    expect(pickerActions(by("phantom"), desktop, true).link.label).toBe("Get Phantom");
  });
});
