import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  CHALLENGE_TTL_SECONDS,
  confirmPasskeyNow,
  disablePasskeyCheck,
  enablePasskeyCheck,
  issueChallenge,
  passkeyConfigFromAppUrl,
  passkeySendGate,
  PasskeyStore,
  registerPasskey,
  type AssertionBody,
  type ChallengeIssued,
  type PasskeyDeps,
  type Purpose,
} from "@/lib/passkey/service";
import { ES256, RS256 } from "@/lib/passkey/webauthn";
import { PAYER, RECIPIENT, OTHER } from "../fixtures/solana";
import { softAuthenticator, type SoftAuthenticator } from "../fixtures/webauthn";
import { createDb, expectDenied, as } from "./db-harness";
import { IDS, pgliteRpc, seedUsers } from "./payments-harness";

/** Real migrations on PGlite, a software authenticator with real signatures. No browser, no device. */
let db: PGlite;
let store: PasskeyStore;
const clock = new Date("2027-01-10T12:00:00Z");
const config = passkeyConfigFromAppUrl("https://paydeck.example")!;
const deps = (): PasskeyDeps => ({ store, config, now: () => clock });
const PAY_A = "pay_aaaaaaaaaaaaaaaaaaaaaaaa";
const PAY_B = "pay_bbbbbbbbbbbbbbbbbbbbbbbb";

beforeAll(async () => {
  db = await createDb();
  store = new PasskeyStore(pgliteRpc(db));
  await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: OTHER });
});

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
};
const issue = async (userId: string, purpose: Purpose, reference?: string): Promise<ChallengeIssued> => {
  const c = await issueChallenge(deps(), { userId, purpose, reference });
  if ("ok" in c) throw new Error(JSON.stringify(c));
  return c;
};
const assertionFor = (a: SoftAuthenticator, c: ChallengeIssued, over: Partial<Parameters<SoftAuthenticator["assert"]>[0]> = {}): AssertionBody => ({
  challengeId: c.challengeId,
  credentialId: a.credentialId,
  ...a.assert({ challenge: c.challenge, origin: config.origin, rpId: config.rpId, ...over }),
});

/** Registers an authenticator for the user and proves it, which turns the check on. */
async function setup(userId: string, alg: number = ES256) {
  // start clean: turning the check off removes the account's passkeys
  await store.setEnabled(userId, false, clock);
  const a = softAuthenticator(alg);
  const reg = await issue(userId, "register");
  ok(
    await registerPasskey(deps(), {
      userId,
      body: { challengeId: reg.challengeId, credentialId: a.credentialId, publicKey: a.publicKeySpki, algorithm: a.algorithm, ...a.register({ challenge: reg.challenge, origin: config.origin }) },
    }),
  );
  const en = await issue(userId, "enable");
  ok(await enablePasskeyCheck(deps(), { userId, body: assertionFor(a, en) }));
  return a;
}

describe("enabling the check", () => {
  it("is off by default and cannot be turned on without a successful assertion with the new passkey", async () => {
    expect(await store.state(IDS.payer)).toEqual({ enabled: false, credentials: 0, verified: 0 });
    const a = softAuthenticator();
    const reg = await issue(IDS.payer, "register");
    ok(await registerPasskey(deps(), { userId: IDS.payer, body: { challengeId: reg.challengeId, credentialId: a.credentialId, publicKey: a.publicKeySpki, algorithm: a.algorithm, ...a.register({ challenge: reg.challenge, origin: config.origin }) } }));
    // Registered but not proven: still off, and the database refuses to switch it on.
    expect(await store.state(IDS.payer)).toEqual({ enabled: false, credentials: 1, verified: 0 });
    expect(await store.setEnabled(IDS.payer, true, clock)).toBe("no_verified_credential");
    // An assertion by a different key fails and enables nothing.
    const wrong = softAuthenticator();
    const en = await issue(IDS.payer, "enable");
    expect(await enablePasskeyCheck(deps(), { userId: IDS.payer, body: { ...assertionFor(wrong, en), credentialId: a.credentialId } })).toMatchObject({ ok: false, status: 403 });
    expect((await store.state(IDS.payer)).enabled).toBe(false);
    // The right key turns it on.
    const en2 = await issue(IDS.payer, "enable");
    ok(await enablePasskeyCheck(deps(), { userId: IDS.payer, body: assertionFor(a, en2) }));
    expect(await store.state(IDS.payer)).toEqual({ enabled: true, credentials: 1, verified: 1 });
    // clean up for the other tests
    const off = await issue(IDS.payer, "disable");
    ok(await disablePasskeyCheck(deps(), { userId: IDS.payer, body: assertionFor(a, off) }));
  });

  it("rejects a registration with a wrong origin, a reused or wrong purpose challenge and a bad key", async () => {
    const a = softAuthenticator();
    const reg = await issue(IDS.other, "register");
    const body = { credentialId: a.credentialId, publicKey: a.publicKeySpki, algorithm: a.algorithm };
    expect(await registerPasskey(deps(), { userId: IDS.other, body: { challengeId: reg.challengeId, ...body, ...a.register({ challenge: reg.challenge, origin: "https://evil.example" }) } })).toMatchObject({ ok: false });
    // the failed attempt consumed the challenge
    expect(await registerPasskey(deps(), { userId: IDS.other, body: { challengeId: reg.challengeId, ...body, ...a.register({ challenge: reg.challenge, origin: config.origin }) } })).toMatchObject({ ok: false });
    // a challenge issued to another account cannot register a passkey for this one
    const foreign = await issue(IDS.payer, "register");
    expect(await registerPasskey(deps(), { userId: IDS.other, body: { challengeId: foreign.challengeId, ...body, ...a.register({ challenge: foreign.challenge, origin: config.origin }) } })).toMatchObject({ ok: false });
    const reg2 = await issue(IDS.other, "register");
    expect(await registerPasskey(deps(), { userId: IDS.other, body: { challengeId: reg2.challengeId, ...body, algorithm: -8, ...a.register({ challenge: reg2.challenge, origin: config.origin }) } })).toMatchObject({ ok: false });
    expect((await store.state(IDS.other)).credentials).toBe(0);
  });
});

describe("the Send gate", () => {
  it("does nothing when the check is not required", async () => {
    expect(await passkeySendGate(deps(), { userId: IDS.payer, reference: PAY_A, required: false, assertion: undefined })).toEqual({ ok: true });
  });

  it("requires an assertion when the check is on, and accepts a valid one bound to the payment (ES256 and RS256)", async () => {
    for (const [user, alg] of [[IDS.payer, ES256], [IDS.recipient, RS256]] as const) {
      const a = await setup(user, alg);
      expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: undefined })).toMatchObject({ ok: false, status: 403, error: "passkey_required" });
      const c = await issue(user, "send", PAY_A);
      expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, c) })).toEqual({ ok: true });
    }
  });

  it("a challenge works once: replaying the same assertion fails", async () => {
    const user = IDS.payer;
    const a = await setup(user);
    const c = await issue(user, "send", PAY_A);
    const assertion = assertionFor(a, c);
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion })).toEqual({ ok: true });
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion })).toMatchObject({ ok: false, error: "passkey_failed" });
    // a second assertion made for the same challenge also fails (consumed)
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, c) })).toMatchObject({ ok: false });
  });

  it("is bound to the payment: an assertion for payment A cannot send payment B", async () => {
    const user = IDS.payer;
    const a = await setup(user);
    const c = await issue(user, "send", PAY_A);
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_B, required: true, assertion: assertionFor(a, c) })).toMatchObject({ ok: false, error: "passkey_failed" });
  });

  it("is bound to the account: another account cannot use someone else's challenge or credential", async () => {
    const a = await setup(IDS.payer);
    const b = await setup(IDS.other);
    const c = await issue(IDS.payer, "send", PAY_A);
    // the other account presents the payer's challenge with its own key
    expect(await passkeySendGate(deps(), { userId: IDS.other, reference: PAY_A, required: true, assertion: assertionFor(b, c) })).toMatchObject({ ok: false });
    // the other account presents a challenge of its own but the payer's credential id
    const c2 = await issue(IDS.other, "send", PAY_A);
    expect(await passkeySendGate(deps(), { userId: IDS.other, reference: PAY_A, required: true, assertion: { ...assertionFor(a, c2) } })).toMatchObject({ ok: false });
  });

  it("is bound to the purpose: a disable or enable challenge cannot authorize a send", async () => {
    const user = IDS.payer;
    const a = await setup(user);
    const c = await issue(user, "disable");
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, c) })).toMatchObject({ ok: false });
  });

  it("expires: an assertion made after the window is refused", async () => {
    const user = IDS.payer;
    const a = await setup(user);
    const c = await issue(user, "send", PAY_A);
    const assertion = assertionFor(a, c);
    const later = new Date(clock.getTime() + (CHALLENGE_TTL_SECONDS + 1) * 1000);
    const lateDeps: PasskeyDeps = { ...deps(), now: () => later };
    expect(await passkeySendGate(lateDeps, { userId: user, reference: PAY_A, required: true, assertion })).toMatchObject({ ok: false, error: "passkey_failed" });
    // inside the window the same assertion would have worked
    const c2 = await issue(user, "send", PAY_A);
    const soon: PasskeyDeps = { ...deps(), now: () => new Date(clock.getTime() + (CHALLENGE_TTL_SECONDS - 5) * 1000) };
    expect(await passkeySendGate(soon, { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, c2) })).toEqual({ ok: true });
  });

  it("refuses a missing user verification flag, a wrong origin and a cloned counter", async () => {
    const user = IDS.payer;
    const a = await setup(user);
    const noUv = await issue(user, "send", PAY_A);
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, noUv, { flags: 0x01 }) })).toMatchObject({ ok: false });
    const evil = await issue(user, "send", PAY_A);
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, evil, { origin: "https://evil.example" }) })).toMatchObject({ ok: false });
    const good = await issue(user, "send", PAY_A);
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, good, { signCount: 500 }) })).toEqual({ ok: true });
    const clone = await issue(user, "send", PAY_A);
    expect(await passkeySendGate(deps(), { userId: user, reference: PAY_A, required: true, assertion: assertionFor(a, clone, { signCount: 400 }) })).toMatchObject({ ok: false });
  });

  it("a send challenge needs a payment or refund reference and an existing passkey", async () => {
    expect(await issueChallenge(deps(), { userId: IDS.payer, purpose: "send" })).toMatchObject({ ok: false, status: 400 });
    expect(await issueChallenge(deps(), { userId: IDS.payer, purpose: "send", reference: "../etc" })).toMatchObject({ ok: false, status: 400 });
    expect(await issueChallenge(deps(), { userId: IDS.payer, purpose: "send", reference: "ref_cccccccccccccccccccccccc" })).toHaveProperty("challengeId");
  });
});

describe("disabling the check", () => {
  it("needs a successful passkey check, then removes the passkeys", async () => {
    const user = IDS.recipient;
    const a = await setup(user);
    const wrong = softAuthenticator();
    const bad = await issue(user, "disable");
    expect(await disablePasskeyCheck(deps(), { userId: user, body: { ...assertionFor(wrong, bad), credentialId: a.credentialId } })).toMatchObject({ ok: false });
    expect((await store.state(user)).enabled).toBe(true);
    const good = await issue(user, "disable");
    ok(await disablePasskeyCheck(deps(), { userId: user, body: assertionFor(a, good) }));
    expect(await store.state(user)).toEqual({ enabled: false, credentials: 0, verified: 0 });
  });
});

describe("fresh confirmation before a key export", () => {
  it("accepts one valid assertion, changes nothing and cannot be replayed", async () => {
    const user = IDS.recipient;
    const a = await setup(user);
    const c = await issue(user, "enable");
    const body = assertionFor(a, c);
    ok(await confirmPasskeyNow(deps(), { userId: user, body }));
    expect((await store.state(user)).enabled).toBe(true);
    expect(await confirmPasskeyNow(deps(), { userId: user, body })).toMatchObject({ ok: false });
  });
  it("refuses another authenticator", async () => {
    const user = IDS.recipient;
    const a = await setup(user);
    const c = await issue(user, "enable");
    const wrong = softAuthenticator();
    expect(await confirmPasskeyNow(deps(), { userId: user, body: { ...assertionFor(wrong, c), credentialId: a.credentialId } })).toMatchObject({ ok: false });
  });
});

describe("database access", () => {
  it("the tables are closed to client roles and the functions to everyone but the server", async () => {
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select * from public.passkey_credentials"));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select * from public.passkey_challenges"));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select * from public.passkey_settings"));
    await expectDenied(as(db, { role: "anon" }, "select public.passkey_state('00000000-0000-0000-0000-000000000000')"));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, `select public.passkey_set_enabled('${IDS.payer}', false)`));
    expect(await as(db, { role: "service_role" }, `select public.passkey_state('${IDS.payer}') as s`)).toHaveLength(1);
  });

  it("limits a user to three passkeys and refuses a duplicate credential id", async () => {
    const user = IDS.other;
    await store.setEnabled(user, false, clock);
    const ids = ["c1", "c2", "c3", "c4"].map((x) => `${x}${"A".repeat(20)}`);
    expect(await store.addCredential(user, ids[0], "AAAA", ES256)).toBe("added");
    expect(await store.addCredential(user, ids[0], "AAAA", ES256)).toBe("exists");
    expect(await store.addCredential(user, ids[1], "AAAA", ES256)).toBe("added");
    expect(await store.addCredential(user, ids[2], "AAAA", ES256)).toBe("added");
    expect(await store.addCredential(user, ids[3], "AAAA", ES256)).toBe("limit");
  });
});

describe("wiring (source checks)", () => {
  it("payment execute and refund submit call the gate before anything is submitted", () => {
    const exec = readFileSync("src/app/api/payments/execute/route.ts", "utf8");
    expect(exec.indexOf("enforceSendCheck(user.id, executeInput.reference, passkey)")).toBeGreaterThan(0);
    expect(exec.indexOf("enforceSendCheck")).toBeLessThan(exec.indexOf("executePayment(paymentDeps()"));
    const refund = readFileSync("src/app/api/refunds/[reference]/submit-signed/route.ts", "utf8");
    expect(refund.indexOf("enforceSendCheck(user.id, reference.data, body.data.passkey)")).toBeGreaterThan(0);
    expect(refund.indexOf("enforceSendCheck")).toBeLessThan(refund.indexOf("submitSignedRefund(refundDeps()"));
  });

  it("the gate fails closed on a read problem for an embedded wallet account and is skipped for external wallets", () => {
    const s = readFileSync("src/server/passkey/index.ts", "utf8");
    expect(s).toContain('if ((await walletKindStrict(userId)) !== "embedded") return false;');
    expect(s).toContain("catch {\n    return json({ error: \"unavailable\"");
    expect(s).toContain('MISSING = new Set(["42883", "42P01", "PGRST202", "PGRST205"])');
  });

  it("checkout and refunds collect the assertion before the wallet signs", () => {
    const checkout = readFileSync("src/features/payments/checkout.tsx", "utf8");
    expect(checkout.indexOf("passkeyForSendIfRequired(order.payment.reference)")).toBeLessThan(checkout.indexOf("signOrderWithEmbedded(order.payerWallet"));
    const refund = readFileSync("src/features/refunds/refund-panel.tsx", "utf8");
    expect(refund.indexOf("passkeyForSendIfRequired(created.data.refund.reference)")).toBeLessThan(refund.indexOf("signOrderWithEmbedded(created.data.signerWallet"));
  });
});
