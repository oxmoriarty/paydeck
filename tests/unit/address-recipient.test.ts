import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseSolanaAddress } from "@/lib/solana/address";
import { classifyRecipientAddress, type AddressInfoReader } from "@/lib/solana/address-safety";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { HttpSolanaRpc, RpcError } from "@/lib/solana/rpc";
import { SYSTEM_PROGRAM } from "@/lib/solana/transfer";
import { issueAddressReference, issueRecipientReference, verifyAddressReference, verifyRecipientReference } from "@/lib/payments/recipient-ref";
import { orderRequestSchema, resolveRequestSchema } from "@/lib/payments/schemas";
import { createTargetOrder, resolveAddressRecipient, type Directory, type DirectoryEntry, type TargetDeps } from "@/lib/payments/targets";
import { addr, PAYER, RECIPIENT } from "../fixtures/solana";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const SECRET = "test-secret-of-sufficient-length-1234";
const NOW = 1_800_000_000_000;

const reader = (info: { owner: string; executable: boolean } | null): AddressInfoReader & { calls: string[] } => {
  const calls: string[] = [];
  return { calls, getAccountOwnerInfo: async (a) => (calls.push(a), info) };
};

describe("parseSolanaAddress", () => {
  it("accepts a base58 address that decodes to 32 bytes, trimming whitespace", () => {
    expect(parseSolanaAddress(RECIPIENT)).toBe(RECIPIENT);
    expect(parseSolanaAddress(`  ${RECIPIENT}\n`)).toBe(RECIPIENT);
    expect(parseSolanaAddress(SYSTEM_PROGRAM)).toBe(SYSTEM_PROGRAM);
  });
  it.each([
    ["empty", ""],
    ["a username", "alice_01"],
    ["too short", "1".repeat(31)],
    ["too long", "1".repeat(45)],
    ["a non base58 character (0, O, I, l)", `${RECIPIENT.slice(0, -1)}0`],
    ["base58 that decodes to 33 bytes", "z".repeat(44)],
    ["base58 that decodes to 31 bytes", "2".repeat(42)],
    ["an inner space", `${RECIPIENT.slice(0, 10)} ${RECIPIENT.slice(10)}`],
    ["a solana: URI", `solana:${RECIPIENT}`],
    ["a non string", 42],
  ])("rejects %s", (_l, v) => {
    expect(parseSolanaAddress(v)).toBeNull();
  });
});

describe("classifyRecipientAddress (mocked RPC)", () => {
  it("allows a wallet that does not exist yet and a system owned account", async () => {
    expect(await classifyRecipientAddress(reader(null), RECIPIENT)).toEqual({ ok: true, exists: false });
    expect(await classifyRecipientAddress(reader({ owner: SYSTEM_PROGRAM, executable: false }), RECIPIENT)).toEqual({ ok: true, exists: true });
  });
  it("rejects executable accounts and programs", async () => {
    expect(await classifyRecipientAddress(reader({ owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true }), RECIPIENT)).toEqual({ ok: false, reason: "program" });
    expect(await classifyRecipientAddress(reader({ owner: "NativeLoader1111111111111111111111111111111", executable: true }), SYSTEM_PROGRAM)).toEqual({ ok: false, reason: "program" });
  });
  it("rejects SPL Token and Token-2022 token accounts and mints", async () => {
    expect(await classifyRecipientAddress(reader({ owner: TOKEN_PROGRAM, executable: false }), RECIPIENT)).toEqual({ ok: false, reason: "token_account" });
    expect(await classifyRecipientAddress(reader({ owner: TOKEN_2022_PROGRAM, executable: false }), RECIPIENT)).toEqual({ ok: false, reason: "token_account" });
  });
  it("rejects accounts owned by any other program", async () => {
    expect(await classifyRecipientAddress(reader({ owner: addr(50), executable: false }), RECIPIENT)).toEqual({ ok: false, reason: "not_wallet" });
  });
  it("lets an RPC failure through so the caller fails closed", async () => {
    const bad: AddressInfoReader = { getAccountOwnerInfo: async () => { throw new RpcError("unavailable"); } };
    await expect(classifyRecipientAddress(bad, RECIPIENT)).rejects.toBeInstanceOf(RpcError);
  });
});

describe("HttpSolanaRpc.getAccountOwnerInfo", () => {
  const ok = (value: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value } }), { status: 200 });
  it("reads owner and executable with no account data and returns null for a missing account", async () => {
    const f = vi.fn(async () => ok({ owner: SYSTEM_PROGRAM, executable: false, lamports: 1, data: ["", "base64"] }));
    expect(await new HttpSolanaRpc("https://rpc.test", f as never).getAccountOwnerInfo(RECIPIENT)).toEqual({ owner: SYSTEM_PROGRAM, executable: false });
    const body = JSON.parse(((f.mock.calls[0] as unknown[])[1] as { body: string }).body);
    expect(body.params[1].dataSlice).toEqual({ offset: 0, length: 0 });
    expect(await new HttpSolanaRpc("https://rpc.test", (async () => ok(null)) as never).getAccountOwnerInfo(RECIPIENT)).toBeNull();
  });
  it("treats a malformed answer as an error, never as safe", async () => {
    await expect(new HttpSolanaRpc("https://rpc.test", (async () => ok({ owner: 5 })) as never).getAccountOwnerInfo(RECIPIENT)).rejects.toMatchObject({ code: "malformed" });
  });
});

describe("address reference", () => {
  it("round trips, expires, and cannot be forged or swapped with an account reference", () => {
    const ref = issueAddressReference(SECRET, RECIPIENT, NOW);
    expect(verifyAddressReference(SECRET, ref, NOW + 1000)).toEqual({ address: RECIPIENT });
    expect(verifyAddressReference(SECRET, ref, NOW + 601_000)).toBeNull();
    expect(verifyAddressReference("another-secret-of-sufficient-length-99", ref, NOW)).toBeNull();
    const [head, mac] = ref.split(".");
    const forged = `${Buffer.from(JSON.stringify({ a: PAYER, e: Math.floor(NOW / 1000) + 600 })).toString("base64url")}`;
    expect(verifyAddressReference(SECRET, `adr_${forged}.${mac}`, NOW)).toBeNull();
    expect(head.startsWith("adr_")).toBe(true);
    // Account references and address references are not interchangeable.
    expect(verifyRecipientReference(SECRET, ref.replace(/^adr_/, "rcp_"), NOW)).toBeNull();
    expect(verifyAddressReference(SECRET, issueRecipientReference(SECRET, "user-1", NOW).replace(/^rcp_/, "adr_"), NOW)).toBeNull();
  });
  it("the order schema accepts exactly one target and an amount for an address", () => {
    const ref = issueAddressReference(SECRET, RECIPIENT, NOW);
    const base = { inputMint: addr(7), idempotencyKey: "abcdefgh12" };
    expect(orderRequestSchema.safeParse({ ...base, addressReference: ref, inputAmountBaseUnits: "5" }).success).toBe(true);
    expect(orderRequestSchema.safeParse({ ...base, addressReference: ref }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, addressReference: ref, invoiceReference: `inv_${"a".repeat(24)}`, inputAmountBaseUnits: "5" }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, recipientWallet: RECIPIENT, inputAmountBaseUnits: "5" }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, addressReference: RECIPIENT, inputAmountBaseUnits: "5" }).success).toBe(false);
  });
  it("the resolve schema takes a username or an address, not both", () => {
    expect(resolveRequestSchema.safeParse({ username: "@alice_01" }).success).toBe(true);
    expect(resolveRequestSchema.safeParse({ address: RECIPIENT }).success).toBe(true);
    expect(resolveRequestSchema.safeParse({ username: "alice_01", address: RECIPIENT }).success).toBe(false);
    expect(resolveRequestSchema.safeParse({ address: "short" }).success).toBe(false);
  });
});

const owner: DirectoryEntry = { userId: "user-owner", username: "ola", displayName: "Ola", accountType: "personal", businessName: null, wallet: RECIPIENT };
const dirWith = (entry: DirectoryEntry | null): Directory => ({ byUsername: async () => null, byUserId: async () => null, byWallet: async (a) => (entry && a === entry.wallet ? entry : null) });
const resolveDeps = (info: { owner: string; executable: boolean } | null, entry: DirectoryEntry | null = null) => ({ directory: dirWith(entry), addressChain: reader(info), secret: SECRET, now: () => NOW });

describe("resolveAddressRecipient", () => {
  it("returns the full address, a signed reference and no username for an unknown wallet", async () => {
    const r = await resolveAddressRecipient(resolveDeps(null), { userId: "u1", wallet: PAYER }, RECIPIENT);
    expect(r).toMatchObject({ ok: true, recipient: { address: RECIPIENT, username: null, accountType: null } });
    if (r.ok) expect(verifyAddressReference(SECRET, r.recipient.reference, NOW)).toEqual({ address: RECIPIENT });
  });
  it("returns the Paydeck username when the address belongs to a Paydeck account", async () => {
    const r = await resolveAddressRecipient(resolveDeps({ owner: SYSTEM_PROGRAM, executable: false }, owner), { userId: "u1", wallet: PAYER }, RECIPIENT);
    expect(r).toMatchObject({ ok: true, recipient: { address: RECIPIENT, username: "ola", displayName: "Ola", accountType: "personal" } });
  });
  it("rejects invalid text, a program, a token account and the payer's own wallet with a clear reason", async () => {
    const d = resolveDeps(null);
    expect(await resolveAddressRecipient(d, { userId: "u1", wallet: PAYER }, "nope")).toMatchObject({ ok: false, status: 422, error: "address_invalid" });
    expect(d.addressChain.calls).toEqual([]);
    expect(await resolveAddressRecipient(resolveDeps({ owner: addr(1), executable: true }), { userId: "u1", wallet: PAYER }, RECIPIENT)).toMatchObject({ ok: false, error: "address_program", message: expect.stringContaining("program") });
    expect(await resolveAddressRecipient(resolveDeps({ owner: TOKEN_PROGRAM, executable: false }), { userId: "u1", wallet: PAYER }, RECIPIENT)).toMatchObject({ ok: false, error: "address_token_account", message: expect.stringContaining("token account") });
    expect(await resolveAddressRecipient(resolveDeps(null), { userId: "u1", wallet: RECIPIENT }, RECIPIENT)).toMatchObject({ ok: false, error: "self_payment" });
    expect(await resolveAddressRecipient(resolveDeps({ owner: SYSTEM_PROGRAM, executable: false }, owner), { userId: "user-owner", wallet: null }, RECIPIENT)).toMatchObject({ ok: false, error: "self_payment" });
  });
  it("fails closed when the chain cannot be read or no chain reader is configured", async () => {
    const down = { directory: dirWith(null), addressChain: { getAccountOwnerInfo: async () => { throw new RpcError("unavailable"); } }, secret: SECRET, now: () => NOW };
    expect(await resolveAddressRecipient(down, { userId: "u1", wallet: PAYER }, RECIPIENT)).toMatchObject({ ok: false, status: 503 });
    expect(await resolveAddressRecipient({ directory: dirWith(null), secret: SECRET }, { userId: "u1", wallet: PAYER }, RECIPIENT)).toMatchObject({ ok: false, status: 503 });
  });
});

describe("createTargetOrder with an address target", () => {
  const input = (reference: string) => ({ payer: { userId: "u1", wallet: PAYER }, target: { kind: "address" as const, reference }, inputMint: addr(7), inputAmountBaseUnits: 5n, idempotencyKey: "abcdefgh12" });
  const deps = (info: { owner: string; executable: boolean } | null) => ({ ...resolveDeps(info), payments: {}, invoices: {} }) as unknown as TargetDeps;
  it("rejects an expired or forged reference before any chain read", async () => {
    const d = deps(null);
    expect(await createTargetOrder(d, input("adr_bad"))).toMatchObject({ ok: false, error: "recipient_reference_invalid" });
    expect(await createTargetOrder(d, input(issueAddressReference(SECRET, RECIPIENT, NOW - 700_000)))).toMatchObject({ ok: false, error: "recipient_reference_invalid" });
    expect((d.addressChain as ReturnType<typeof reader>).calls).toEqual([]);
  });
  it("re-checks the chain at order time: an address that became a token account is refused", async () => {
    const ref = issueAddressReference(SECRET, RECIPIENT, NOW);
    expect(await createTargetOrder(deps({ owner: TOKEN_PROGRAM, executable: false }), input(ref))).toMatchObject({ ok: false, error: "address_token_account" });
  });
});

describe("wiring (source level)", () => {
  it("the order route and pay form carry the address only as a signed reference", () => {
    expect(read("src/app/api/payments/order/route.ts")).toContain("addressReference");
    const form = read("src/features/payments/pay-form.tsx");
    expect(form).toContain("addressReference: recipient.reference");
    expect(form).toContain("Transfers to an address can't be reversed. Check it carefully.");
    expect(form).toContain("recipient.address");
    expect(read("src/features/payments/checkout.tsx")).not.toMatch(/recipientWallet|recipientAddress/);
  });
  it("the ATA rent row shows only when the recipient account is missing", () => {
    const src = read("src/features/payments/checkout.tsx");
    expect(src).not.toContain("Not needed (account exists)");
    expect(src.match(/!q\.ata\.recipientUsdcAccountExists &&/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it("guest invoice checkout is untouched by address recipients", () => {
    expect(read("src/lib/payments/guest-invoice.ts")).not.toMatch(/adr_|addressReference|address-safety/);
    expect(read("src/features/payments/guest-invoice-checkout.tsx")).not.toMatch(/addressReference/);
  });
});
