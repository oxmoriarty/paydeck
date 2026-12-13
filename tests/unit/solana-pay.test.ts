import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { destinationHref, parseQrPayload, rejectMessage } from "@/lib/qr/parse";
import { cleanDisplayText, parseTransferRequest } from "@/lib/solana/solana-pay";
import { buildSolTransfer, buildUsdcTransfer, MEMO_PROGRAM, SYSTEM_PROGRAM } from "@/lib/solana/transfer";
import { deriveAta } from "@/lib/solana/ata";
import { parseTransaction } from "@/lib/solana/transaction";
import { addr, BLOCKHASH, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const REF1 = addr(41);
const REF2 = addr(42);
const MINT = addr(77);
const uri = (q: string, who = RECIPIENT) => `solana:${who}${q}`;

describe("parseTransferRequest", () => {
  it("reads every field of a valid request", () => {
    const r = parseTransferRequest(uri(`?amount=1.5&spl-token=${MINT}&reference=${REF1}&label=Shop%20One&message=Order%20%2312&memo=inv-12`));
    expect(r).toEqual({ ok: true, request: { recipient: RECIPIENT, amount: "1.5", splToken: MINT, references: [REF1], label: "Shop One", message: "Order #12", memo: "inv-12" } });
  });
  it("is native SOL when spl-token is absent", () => {
    expect(parseTransferRequest(uri("?amount=0.25"))).toMatchObject({ ok: true, request: { splToken: null, amount: "0.25", references: [], memo: null, label: null } });
  });
  it("keeps several references in order and drops repeats", () => {
    const r = parseTransferRequest(uri(`?amount=1&reference=${REF1}&reference=${REF2}&reference=${REF1}`));
    expect(r).toMatchObject({ ok: true, request: { references: [REF1, REF2] } });
  });
  it("refuses more than five references", () => {
    const refs = [1, 2, 3, 4, 5, 6].map((n) => `reference=${addr(50 + n)}`).join("&");
    expect(parseTransferRequest(uri(`?amount=1&${refs}`))).toEqual({ ok: false, error: "too_many_references" });
  });
  it("refuses transaction requests", () => {
    expect(parseTransferRequest("solana:https://example.com/api/pay")).toEqual({ ok: false, error: "transaction_request" });
    expect(parseTransferRequest("solana:https%3A%2F%2Fexample.com%2Fapi%2Fpay")).toEqual({ ok: false, error: "transaction_request" });
    expect(parseTransferRequest("SOLANA:HTTP://example.com/x?amount=1")).toEqual({ ok: false, error: "transaction_request" });
  });
  it.each([
    ["no amount", uri(""), "amount_missing"],
    ["zero amount", uri("?amount=0"), "amount_invalid"],
    ["zero decimals", uri("?amount=0.000"), "amount_invalid"],
    ["negative", uri("?amount=-1"), "amount_invalid"],
    ["exponent", uri("?amount=1e3"), "amount_invalid"],
    ["comma", uri("?amount=1,5"), "amount_invalid"],
    ["empty", uri("?amount="), "amount_invalid"],
    ["trailing dot", uri("?amount=1."), "amount_invalid"],
    ["too many decimals", uri("?amount=0.1234567890123456789"), "amount_invalid"],
    ["repeated amount", uri("?amount=1&amount=2"), "duplicate_field"],
    ["bad token", uri("?amount=1&spl-token=nope"), "token_invalid"],
    ["bad reference", uri("?amount=1&reference=abc"), "reference_invalid"],
    ["recipient as reference", uri(`?amount=1&reference=${RECIPIENT}`), "reference_invalid"],
    ["bad recipient", uri("?amount=1", "notanaddress"), "recipient_invalid"],
    ["empty memo", uri("?amount=1&memo="), "memo_invalid"],
    ["control character in memo", uri("?amount=1&memo=a%0Ab"), "memo_invalid"],
    ["memo over 200 bytes", uri(`?amount=1&memo=${"x".repeat(201)}`), "memo_invalid"],
    ["not solana", "https://example.com", "not_transfer_request"],
  ])("refuses %s", (_n, input, error) => {
    expect(parseTransferRequest(input)).toEqual({ ok: false, error });
  });
  it("cleans label and message: no control, direction or zero width characters, capped length", () => {
    expect(cleanDisplayText("a\u202Eb\u200Bc\nd", 64)).toBe("a b c d");
    expect(cleanDisplayText("   ", 64)).toBeNull();
    const long = cleanDisplayText("x".repeat(500), 64) as string;
    expect(Array.from(long).length).toBeLessThanOrEqual(64);
    const r = parseTransferRequest(uri("?amount=1&label=%3Cscript%3Ealert(1)%3C%2Fscript%3E"));
    // Kept as plain text. React renders it escaped, never as markup.
    expect(r).toMatchObject({ ok: true, request: { label: "<script>alert(1)</script>" } });
  });
});

describe("scanner payloads", () => {
  const opts = { allowedOrigins: ["https://paydeck.example"], allowSolana: true };
  it("accepts a plain address and a transfer request, only when the scanner allows it", () => {
    expect(parseQrPayload(RECIPIENT, opts)).toEqual({ ok: true, destination: { kind: "address", address: RECIPIENT, path: `/app/pay?address=${RECIPIENT}` } });
    const text = uri(`?amount=2&spl-token=${USDC}`);
    const r = parseQrPayload(text, opts);
    expect(r).toMatchObject({ ok: true, destination: { kind: "transfer", uri: text, request: { amount: "2", splToken: USDC } } });
    expect(parseQrPayload(RECIPIENT, { allowedOrigins: opts.allowedOrigins })).toEqual({ ok: false, reason: "not_paydeck" });
    expect(parseQrPayload(text, { allowedOrigins: opts.allowedOrigins })).toEqual({ ok: false, reason: "not_paydeck" });
  });
  it("still accepts Paydeck codes", () => {
    expect(parseQrPayload("https://paydeck.example/u/alice", opts)).toMatchObject({ ok: true, destination: { kind: "personal", username: "alice" } });
  });
  it("refuses a transaction request with a clear message", () => {
    const r = parseQrPayload("solana:https://shop.example/pay", opts);
    expect(r).toMatchObject({ ok: false, reason: "transaction_request" });
    expect((r as { message: string }).message).toMatch(/transaction request/i);
    expect(rejectMessage("transaction_request")).toMatch(/does not support/);
  });
  it("gives a specific message for an invalid transfer request", () => {
    expect(parseQrPayload(uri("?amount=0"), opts)).toMatchObject({ ok: false, reason: "bad_transfer_request", message: expect.stringMatching(/amount/) });
  });
  it("opens only inside the app", () => {
    const d = (parseQrPayload(RECIPIENT, opts) as { destination: Parameters<typeof destinationHref>[0] }).destination;
    expect(destinationHref(d, true)).toBe(`/app/pay?address=${RECIPIENT}`);
    expect(destinationHref(d, false)).toBe("/login");
  });
});

/** Minimal legacy message decoder for assertions. */
function decode(tx: string) {
  const m = parseTransaction(tx);
  const b = Buffer.from(m.messageBytes);
  const header = { signers: b[0], readonlySigned: b[1], readonlyUnsigned: b[2] };
  let o = 3;
  const n = b[o++];
  o += 32 * n + 32;
  const count = b[o++];
  const ixs: { program: string; accounts: number[]; data: Buffer }[] = [];
  const readLen = () => {
    let v = b[o++];
    if (v & 0x80) v = (v & 0x7f) | (b[o++] << 7);
    return v;
  };
  for (let i = 0; i < count; i++) {
    const program = m.accountKeys[b[o++]];
    const accounts = Array.from(b.subarray(o + 1, o + 1 + b[o]));
    o += 1 + b[o];
    const len = readLen();
    ixs.push({ program, accounts, data: Buffer.from(b.subarray(o, o + len)) });
    o += len;
  }
  return { keys: m.accountKeys, header, ixs };
}
const isReadonlyNonSigner = (d: ReturnType<typeof decode>, key: string) => {
  const i = d.keys.indexOf(key);
  return i >= d.keys.length - d.header.readonlyUnsigned && i >= d.header.signers;
};

describe("transfer instruction construction", () => {
  it("SOL: references are read-only non-signer keys on the transfer, memo is a Memo instruction", () => {
    const { transactionBase64 } = buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 5_000_000n, recentBlockhash: BLOCKHASH, extras: { references: [REF1, REF2], memo: "inv-12" } });
    const d = decode(transactionBase64);
    expect(d.ixs).toHaveLength(2);
    expect(d.ixs[0].program).toBe(MEMO_PROGRAM);
    expect(d.ixs[0].accounts).toEqual([]);
    expect(d.ixs[0].data.toString("utf8")).toBe("inv-12");
    const t = d.ixs[1];
    expect(t.program).toBe(SYSTEM_PROGRAM);
    expect(t.accounts.map((i) => d.keys[i])).toEqual([PAYER, RECIPIENT, REF1, REF2]);
    expect(t.data.readBigUInt64LE(4)).toBe(5_000_000n);
    for (const r of [REF1, REF2]) expect(isReadonlyNonSigner(d, r)).toBe(true);
    expect(d.header.signers).toBe(1);
    expect(d.keys[0]).toBe(PAYER);
  });
  it("SOL without extras keeps the old layout", () => {
    const d = decode(buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 1n, recentBlockhash: BLOCKHASH }).transactionBase64);
    expect(d.keys).toEqual([PAYER, RECIPIENT, SYSTEM_PROGRAM]);
    expect(d.ixs).toHaveLength(1);
  });
  it("token: references on TransferChecked, memo first, create ATA kept", async () => {
    const { transactionBase64, destinationAta } = await buildUsdcTransfer({
      sender: PAYER, recipient: RECIPIENT, usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, amountBaseUnits: 2_000_000n, decimals: 6,
      recentBlockhash: BLOCKHASH, createRecipientAta: true, extras: { references: [REF1], memo: "héllo" },
    });
    const d = decode(transactionBase64);
    expect(d.ixs.map((i) => i.program)).toEqual([MEMO_PROGRAM, "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", TOKEN_PROGRAM]);
    expect(d.ixs[0].data.toString("utf8")).toBe("héllo");
    const t = d.ixs[2];
    expect(t.accounts.map((i) => d.keys[i]).slice(2)).toEqual([destinationAta, PAYER, REF1]);
    expect(t.data[0]).toBe(12);
    expect(t.data.readBigUInt64LE(1)).toBe(2_000_000n);
    expect(isReadonlyNonSigner(d, REF1)).toBe(true);
    expect(isReadonlyNonSigner(d, MEMO_PROGRAM)).toBe(true);
    expect(d.keys.indexOf(await deriveAta(PAYER, TOKEN_PROGRAM, USDC))).toBeGreaterThan(0);
  });
  it("refuses a reference that equals an account already in the transaction", () => {
    expect(() => buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 1n, recentBlockhash: BLOCKHASH, extras: { references: [PAYER] } })).toThrow("invalid_reference");
    expect(() => buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 1n, recentBlockhash: BLOCKHASH, extras: { references: [SYSTEM_PROGRAM] } })).toThrow("invalid_reference");
  });
  it("signature slot stays empty and the base64 decodes", () => {
    const t = parseTransaction(buildSolTransfer({ sender: PAYER, recipient: RECIPIENT, lamports: 1n, recentBlockhash: BLOCKHASH, extras: { memo: "x" } }).transactionBase64);
    expect(bs58.encode(t.signatures[0])).toBe(bs58.encode(new Uint8Array(64)));
  });
});
