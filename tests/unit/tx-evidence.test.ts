import { describe, expect, it } from "vitest";
import type { ParsedInstruction } from "@/lib/solana/rpc";
import { analyzeFinalizedTransaction, verifyFinalizedPayment, type VerificationExpectation } from "@/lib/solana/verify-payment";
import { deriveAta } from "@/lib/solana/ata";
import { WSOL } from "../fixtures/jupiter";
import { addr, BLOCKHASH, BONK, finalizedTx, initTokenAccount, OTHER, PAYER, RECIPIENT, sigOf, sysCreateAccount, sysTransfer, TEMP_WSOL, TOKEN_PROGRAM, UNRELATED, USDC } from "../fixtures/solana";

const SIG = sigOf(3);
const RENT = 2_039_280;
const exp = (over: Partial<VerificationExpectation> = {}): VerificationExpectation => ({
  signature: SIG,
  payerWallet: PAYER,
  recipientWallet: RECIPIENT,
  usdcMint: USDC,
  usdcTokenProgram: TOKEN_PROGRAM,
  inputMint: WSOL,
  inputAmountBaseUnits: 100_000_000n,
  recentBlockhash: BLOCKHASH,
  ...over,
});
const run = async (o: Omit<Parameters<typeof finalizedTx>[0], "signature"> & { signature?: string }, e: Partial<VerificationExpectation> = {}) => analyzeFinalizedTransaction(await finalizedTx({ signature: SIG, ...o }), exp(e));

describe("SOL input is computed from transaction evidence", () => {
  it("separates the real swap input from the network fee", async () => {
    const r = await run({ fee: 5000 });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
    if (r.kind === "verified") expect(r.evidence).toMatchObject({ feeLamports: "5000", netPayerDebitLamports: "100005000", swapInput: "100000000", ataRentLamports: "0" });
  });

  it("does not count a large priority fee as swap input", async () => {
    const r = await run({ fee: 2_500_000 });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
  });

  it("separates ATA rent paid for the recipient's USDC account from the swap input", async () => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const r = await run({ extraPayerDebit: RENT, extraInstructions: [sysCreateAccount(PAYER, ata, RENT)] });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
    if (r.kind === "verified") expect(r.evidence.ataRentLamports).toBe(String(RENT));
  });

  it("finds ATA rent in inner instructions (the ATA program creates the account by CPI)", async () => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const r = await run({ extraPayerDebit: RENT, innerInstructions: [sysCreateAccount(PAYER, ata, RENT)] });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
  });

  it("rejects a swap input above what the Jupiter order authorized", async () => {
    expect(await run({ swapLamports: 150_000_000 })).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
    // One lamport over the authorization is still rejected, exactly the authorization passes.
    expect(await run({ swapLamports: 100_000_001 })).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
    expect(await run({ swapLamports: 100_000_000 })).toMatchObject({ kind: "verified" });
  });

  it("does not let extra rent beyond the allowed ATA rent hide an over-spend", async () => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const r = await run({ extraPayerDebit: 50_000_000, extraInstructions: [sysTransfer(PAYER, ata, 50_000_000)] });
    expect(r).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
  });

  it("rejects unrelated SOL transfers out of the payer", async () => {
    const r = await run({ extraPayerDebit: 1_000_000, extraInstructions: [sysTransfer(PAYER, UNRELATED, 1_000_000)] });
    expect(r).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
  });

  it("rejects a payer debit that no instruction explains", async () => {
    expect(await run({ extraPayerDebit: 1_000_000 })).toEqual({ kind: "mismatch", reason: "unexplained_sol_debit" });
  });

  it("rejects an unrelated transfer hidden in inner instructions", async () => {
    const r = await run({ extraPayerDebit: 1_000, innerInstructions: [sysTransfer(PAYER, UNRELATED, 1_000)] });
    expect(r).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
  });

  it("accepts debits only to token accounts the payer owns (temporary wSOL account)", async () => {
    const r = await run({ instructions: [sysTransfer(PAYER, TEMP_WSOL, 100_000_000), initTokenAccount(TEMP_WSOL, WSOL, PAYER)] });
    expect(r).toMatchObject({ kind: "verified" });
    // The same transfer without proof that the destination belongs to the payer is unrelated.
    expect(await run({ instructions: [sysTransfer(PAYER, TEMP_WSOL, 100_000_000)] })).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
    expect(await run({ instructions: [sysTransfer(PAYER, TEMP_WSOL, 100_000_000), initTokenAccount(TEMP_WSOL, WSOL, OTHER)] })).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
  });

  it("rejects a payer lamport balance that did not fall by at least the fee", async () => {
    expect(await run({ payerLamportsBefore: 5, payerLamportsAfter: 5 })).toEqual({ kind: "mismatch", reason: "input_mismatch" });
  });
});

describe("Requires Review on insufficient evidence (never Paid)", () => {
  it.each([
    ["fee missing", { omit: ["fee"] }, "missing_fee"],
    ["instructions missing", { omit: ["instructions"] }, "missing_instructions"],
    ["inner instructions missing", { omit: ["innerInstructions"] }, "missing_instructions"],
  ] as const)("%s", async (_l, over, reason) => {
    expect(await run({ omit: [...over.omit] })).toEqual({ kind: "insufficient_evidence", reason });
  });

  it("an unparsed system program instruction cannot be classified", async () => {
    const unparsed: ParsedInstruction = { programId: "11111111111111111111111111111111", accounts: [PAYER], parsed: undefined };
    expect(await run({ extraInstructions: [unparsed] })).toEqual({ kind: "insufficient_evidence", reason: "unparsed_system_instruction" });
  });

  it("a transaction without meta is not verified", async () => {
    const tx = await finalizedTx({ signature: SIG });
    tx.meta = null;
    expect(await analyzeFinalizedTransaction(tx, exp())).toMatchObject({ kind: "pending" });
  });

  it("a payer that is not the fee payer needs no fee evidence", async () => {
    const tx = await finalizedTx({ signature: SIG, omit: ["fee"] });
    tx.transaction.message.accountKeys = [{ pubkey: addr(14), signer: true }, ...tx.transaction.message.accountKeys];
    // shift account indexes of balances by one to keep the fixture consistent
    for (const list of [tx.meta!.preTokenBalances, tx.meta!.postTokenBalances]) for (const b of list ?? []) b.accountIndex += 1;
    tx.meta!.preBalances = [1_000_000_000, ...tx.meta!.preBalances];
    tx.meta!.postBalances = [999_995_000, ...tx.meta!.postBalances];
    tx.meta!.postBalances[1] = tx.meta!.preBalances[1] - 100_000_000;
    expect(await analyzeFinalizedTransaction(tx, exp())).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
  });
});

describe("signer, mint and recipient checks", () => {
  it("rejects a transaction the payer did not sign and an unexpected payer wallet", async () => {
    expect(await run({ payerSigner: false })).toEqual({ kind: "mismatch", reason: "payer_not_signer" });
    expect(await run({}, { payerWallet: OTHER })).toEqual({ kind: "mismatch", reason: "payer_not_signer" });
  });
  it("rejects the wrong USDC mint and the wrong recipient", async () => {
    expect(await run({ destinationMint: addr(41) })).toEqual({ kind: "mismatch", reason: "destination_missing" });
    expect(await run({ recipient: OTHER })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
    expect(await run({ destinationOwner: OTHER })).toEqual({ kind: "mismatch", reason: "destination_missing" });
  });
  it("rejects a failed transaction", async () => {
    expect(await run({ err: { InstructionError: [0, "Custom"] } })).toEqual({ kind: "failed_onchain" });
  });
});

describe("SPL input gets equivalent checks", () => {
  const spl = { inputMint: BONK, inputAmountBaseUnits: 1000n };
  it("verifies spend within the authorization and records evidence", async () => {
    const r = await run({ inputMint: BONK }, spl);
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 1000n });
  });
  it("rejects spend above the authorization", async () => {
    expect(await run({ inputMint: BONK, inputBefore: "1001" }, spl)).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
  });
  it("rejects no spend of the input mint", async () => {
    expect(await run({ inputMint: BONK, inputBefore: "7", inputAfter: "7" }, spl)).toEqual({ kind: "mismatch", reason: "input_mismatch" });
  });
  it("rejects a SOL debit beyond fee and permitted rent", async () => {
    const r = await run({ inputMint: BONK, extraPayerDebit: 1_000_000, extraInstructions: [sysTransfer(PAYER, UNRELATED, 1_000_000)] }, spl);
    expect(r).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
    expect(await run({ inputMint: BONK, extraPayerDebit: 1_000_000 }, spl)).toEqual({ kind: "mismatch", reason: "unexplained_sol_debit" });
  });
  it("allows the recipient ATA rent as an explicit cost", async () => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    expect(await run({ inputMint: BONK, extraPayerDebit: RENT, extraInstructions: [sysCreateAccount(PAYER, ata, RENT)] }, spl)).toMatchObject({ kind: "verified" });
  });
  it("rejects a token other than the input leaving the payer", async () => {
    const tx = await finalizedTx({ signature: SIG, inputMint: BONK });
    tx.meta!.preTokenBalances!.push({ accountIndex: 2, mint: addr(77), owner: PAYER, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: "50", decimals: 6 } });
    tx.meta!.postTokenBalances!.push({ accountIndex: 2, mint: addr(77), owner: PAYER, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: "0", decimals: 6 } });
    expect(await analyzeFinalizedTransaction(tx, exp(spl))).toEqual({ kind: "mismatch", reason: "unrelated_token_debit" });
  });
  it("rejects the wrong mint at the destination and the wrong recipient", async () => {
    expect(await run({ inputMint: BONK, destinationMint: addr(41) }, spl)).toEqual({ kind: "mismatch", reason: "destination_missing" });
    expect(await run({ inputMint: BONK, recipient: OTHER }, spl)).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
  });
});

describe("finality and duplicate signature handling", () => {
  it("never verifies below finalized", async () => {
    const tx = await finalizedTx({ signature: SIG });
    const rpc = { getSignatureStatus: async () => ({ confirmationStatus: "confirmed" as const, err: null }), getFinalizedTransaction: async () => tx } as never;
    expect(await verifyFinalizedPayment(rpc, exp())).toEqual({ kind: "pending", confirmationStatus: "confirmed" });
  });
  it("rejects evidence whose signature differs from the one recorded for the payment", async () => {
    expect(await run({ signature: sigOf(9) })).toEqual({ kind: "mismatch", reason: "signature_mismatch" });
  });
});
