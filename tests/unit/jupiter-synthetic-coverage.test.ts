/**
 * CLASS: SYNTHETIC. Every transaction in this file is hand built by tests/fixtures/solana.ts from the
 * documented RPC jsonParsed format. None of it is real chain data and none of it is evidence about
 * Mainnet behavior. It exercises the verifier decision rules one pattern at a time (spec section 7.A).
 * Real public Jupiter data is in jupiter-public-historical.test.ts. Paydeck acceptance fixtures live in
 * tests/fixtures/jupiter-mainnet/paydeck-acceptance and are intentionally empty.
 */
import { describe, expect, it } from "vitest";
import { evaluateSettlement, minimumFor } from "@/lib/invoices/settlement";
import { deriveAta } from "@/lib/solana/ata";
import { HttpSolanaRpc, parsedTransactionSchema, RpcError, type ParsedInstruction } from "@/lib/solana/rpc";
import { analyzeFinalizedTransaction, verifyFinalizedPayment, type VerificationExpectation } from "@/lib/solana/verify-payment";
import { WSOL } from "../fixtures/jupiter";
import { addr, BLOCKHASH, BONK, finalizedTx, initTokenAccount, OTHER, PAYER, RECIPIENT, sigOf, sysCreateAccount, sysTransfer, TOKEN_PROGRAM, UNRELATED, USDC } from "../fixtures/solana";

const SIG = sigOf(3);
const RENT = 2_039_280;
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const jupiterIx: ParsedInstruction = { programId: JUPITER_V6, accounts: [PAYER] };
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
type Opts = Omit<Parameters<typeof finalizedTx>[0], "signature"> & { signature?: string };
const run = async (o: Opts = {}, e: Partial<VerificationExpectation> = {}) => analyzeFinalizedTransaction(await finalizedTx({ signature: SIG, ...o }), exp(e));
const spl = { inputMint: BONK, inputBefore: "1000", inputAfter: "0" };
const splExp = { inputMint: BONK, inputAmountBaseUnits: 1000n };

describe("SYNTHETIC: swap inputs", () => {
  it("SOL to USDC is verified from balances", async () => {
    expect(await run()).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 5_000_000n, inputSpentBaseUnits: 100_000_000n });
  });
  it("SPL to USDC is verified from balances", async () => {
    expect(await run(spl, splExp)).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 5_000_000n, inputSpentBaseUnits: 1000n });
  });
});

describe("SYNTHETIC: recipient, mint and token program", () => {
  it("accepts the intended recipient and rejects another wallet's USDC account", async () => {
    expect(await run()).toMatchObject({ kind: "verified" });
    expect(await run({ recipient: OTHER })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
  });
  it("rejects a token account whose owner is not the recipient even at the right address", async () => {
    expect(await run({ destinationOwner: OTHER })).toEqual({ kind: "mismatch", reason: "destination_missing" });
  });
  it("rejects a credited mint that is not the USDC mint", async () => {
    expect(await run({ destinationMint: addr(41) })).toEqual({ kind: "mismatch", reason: "destination_missing" });
  });
  it("rejects a token program that differs from the expected USDC token program", async () => {
    // Expecting Token-2022 derives a different ATA, which is absent from the transaction.
    expect(await run({}, { usdcTokenProgram: TOKEN_2022 })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
    // The right address but a balance entry that reports another token program is contradictory.
    const tx = await finalizedTx({ signature: SIG });
    tx.meta!.postTokenBalances![0].programId = TOKEN_2022;
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "mismatch", reason: "destination_missing" });
  });
  it("does not accept USDC credited to a different account than the recipient's associated account", async () => {
    expect(await run({ destinationKey: addr(77) })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
  });
});

describe("SYNTHETIC: amounts, settlement minimum and Underpaid", () => {
  it("measures the credited amount as post minus pre balance, including an existing balance", async () => {
    const r = await run({ usdcBefore: "2000000", usdcAfter: "7000000" });
    expect(r).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 5_000_000n });
  });
  it("a correct amount settles Paid and an amount below the minimum stays Underpaid, never Paid", async () => {
    const target = 5_000_000n;
    const min = minimumFor(target, 50);
    expect(min).toBe(4_975_000n);
    for (const [actual, outcome] of [
      [target, "paid"],
      [min, "paid"],
      [min - 1n, "underpaid"],
      [1n, "underpaid"],
    ] as const) {
      const tx = await finalizedTx({ signature: SIG, usdcAfter: actual.toString() });
      const v = await analyzeFinalizedTransaction(tx, exp());
      expect(v.kind).toBe("verified");
      if (v.kind === "verified") expect(evaluateSettlement(target, v.actualUsdcBaseUnits, 50).outcome).toBe(outcome);
    }
  });
  it("a payment request needs the full target (zero tolerance)", () => {
    expect(evaluateSettlement(5_000_000n, 4_999_999n, 0).outcome).toBe("underpaid");
  });
  it("a credit of zero or less is not a payment", async () => {
    expect(await run({ usdcBefore: "5000000", usdcAfter: "5000000" })).toEqual({ kind: "mismatch", reason: "no_usdc_received" });
    expect(await run({ usdcBefore: "5000000", usdcAfter: "4000000" })).toEqual({ kind: "mismatch", reason: "no_usdc_received" });
  });
});

describe("SYNTHETIC: token account and ATA creation", () => {
  it("recipient ATA creation funded by the payer is a separate cost, not swap input", async () => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const r = await run({ usdcBefore: null, extraPayerDebit: RENT, extraInstructions: [sysCreateAccount(PAYER, ata, RENT)] });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n, actualUsdcBaseUnits: 5_000_000n });
    if (r.kind === "verified") expect(r.evidence.ataRentLamports).toBe(String(RENT));
  });
  it("ATA rent above the allowed rent cannot hide extra spend", async () => {
    const ata = await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC);
    const r = await run({ usdcBefore: null, extraPayerDebit: RENT + 10_000_000, extraInstructions: [sysCreateAccount(PAYER, ata, RENT + 10_000_000)] });
    expect(r).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
  });
  it("a temporary token account the payer owns, created and closed in the transaction, is not an unrelated transfer", async () => {
    const temp = addr(33);
    const r = await run({ extraInstructions: [sysCreateAccount(PAYER, temp, RENT), initTokenAccount(temp, WSOL, PAYER)] });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
  });
  it("account creation for a token account owned by someone else is an unrelated transfer", async () => {
    const r = await run({ extraPayerDebit: RENT, extraInstructions: [sysCreateAccount(PAYER, UNRELATED, RENT), initTokenAccount(UNRELATED, WSOL, OTHER)] });
    expect(r).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
  });
});

describe("SYNTHETIC: platform fees and unrelated transfers", () => {
  it("a USDC platform fee credited to another account is not counted as settlement", async () => {
    const tx = await finalizedTx({ signature: SIG, usdcAfter: "4950000" });
    tx.transaction.message.accountKeys.push({ pubkey: addr(50), signer: false });
    tx.meta!.preBalances.push(0);
    tx.meta!.postBalances.push(0);
    tx.meta!.preTokenBalances!.push({ accountIndex: 3, mint: USDC, owner: OTHER, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: "0", decimals: 6 } });
    tx.meta!.postTokenBalances!.push({ accountIndex: 3, mint: USDC, owner: OTHER, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: "50000", decimals: 6 } });
    const r = await analyzeFinalizedTransaction(tx, exp());
    expect(r).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 4_950_000n });
  });
  it("USDC that reaches only a fee account is not a payment to the recipient", async () => {
    const r = await run({ usdcBefore: "0", usdcAfter: "0" });
    expect(r).toEqual({ kind: "mismatch", reason: "no_usdc_received" });
  });
  it("a lamport fee sent by the payer to a platform wallet is rejected, not folded into settlement", async () => {
    expect(await run({ extraPayerDebit: 500_000, extraInstructions: [sysTransfer(PAYER, UNRELATED, 500_000)] })).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
  });
  it("the network and priority fee is never counted as swap input or settlement", async () => {
    const r = await run({ fee: 3_000_000 });
    expect(r).toMatchObject({ kind: "verified", inputSpentBaseUnits: 100_000_000n });
    if (r.kind === "verified") expect(r.evidence.feeLamports).toBe("3000000");
  });
});

describe("SYNTHETIC: multiple instructions and inner instructions", () => {
  const memo: ParsedInstruction = { program: "spl-memo", programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: "hello" };
  it("ignores unrelated non system instructions at top level and inner level", async () => {
    const r = await run({ extraInstructions: [memo, jupiterIx], innerInstructions: [memo] });
    expect(r).toMatchObject({ kind: "verified" });
  });
  it("sees a transfer hidden in an inner instruction after several benign instructions", async () => {
    const r = await run({ extraPayerDebit: 1_000, extraInstructions: [memo, jupiterIx], innerInstructions: [memo, sysTransfer(PAYER, UNRELATED, 1_000)] });
    expect(r).toEqual({ kind: "mismatch", reason: "unrelated_transfer" });
  });
  it("a Jupiter instruction alone never verifies a payment", async () => {
    expect(await run({ usdcBefore: "0", usdcAfter: "0", extraInstructions: [jupiterIx], innerInstructions: [jupiterIx] })).toEqual({ kind: "mismatch", reason: "no_usdc_received" });
    expect(await run({ recipient: OTHER, extraInstructions: [jupiterIx] })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
  });
});

describe("SYNTHETIC: address lookup tables", () => {
  it("resolves the recipient account when it is loaded from a lookup table (jsonParsed accountKeys include loaded keys)", async () => {
    const tx = await finalizedTx({ signature: SIG });
    const raw = JSON.parse(JSON.stringify(tx));
    raw.transaction.message.accountKeys[1] = { ...raw.transaction.message.accountKeys[1], source: "lookupTable" };
    raw.transaction.message.addressTableLookups = [{ accountKey: addr(60), writableIndexes: [0], readonlyIndexes: [] }];
    raw.meta.loadedAddresses = { writable: [raw.transaction.message.accountKeys[1].pubkey], readonly: [] };
    const parsed = parsedTransactionSchema.parse(raw);
    expect(await analyzeFinalizedTransaction(parsed, exp())).toMatchObject({ kind: "verified" });
  });
  it("a lookup table loaded account can never satisfy the signer requirement", async () => {
    const tx = await finalizedTx({ signature: SIG, payerSigner: false });
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "mismatch", reason: "payer_not_signer" });
  });
});

describe("SYNTHETIC: failed, duplicate and mis-bound transactions", () => {
  it("a failed transaction is failed_onchain even when balances look like a payment", async () => {
    expect(await run({ err: { InstructionError: [2, { Custom: 6001 }] } })).toEqual({ kind: "failed_onchain" });
  });
  it("evidence for a different signature than the payment's recorded one is rejected", async () => {
    expect(await run({ signature: sigOf(9) })).toEqual({ kind: "mismatch", reason: "signature_mismatch" });
    const tx = await finalizedTx({ signature: sigOf(9) });
    tx.transaction.signatures = [sigOf(9), SIG];
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "mismatch", reason: "signature_mismatch" });
  });
  it("verifying the same signature twice yields the same single measurement (the settle step is idempotent per signature in the database tests)", async () => {
    const tx = await finalizedTx({ signature: SIG });
    const a = await analyzeFinalizedTransaction(tx, exp());
    const b = await analyzeFinalizedTransaction(tx, exp());
    expect(b).toEqual(a);
  });
  it("a transaction bound to another order blockhash is rejected", async () => {
    expect(await run({ blockhash: addr(99) })).toEqual({ kind: "mismatch", reason: "blockhash_mismatch" });
  });
  it("only finalized commitment verifies", async () => {
    const tx = await finalizedTx({ signature: SIG });
    for (const confirmationStatus of ["processed", "confirmed"] as const) {
      const rpc = { getSignatureStatus: async () => ({ confirmationStatus, err: null }), getFinalizedTransaction: async () => tx } as never;
      expect(await verifyFinalizedPayment(rpc, exp())).toEqual({ kind: "pending", confirmationStatus });
    }
    const missing = { getSignatureStatus: async () => null } as never;
    expect(await verifyFinalizedPayment(missing, exp())).toEqual({ kind: "not_found" });
  });
});

describe("SYNTHETIC: missing or incomplete metadata goes to Requires Review", () => {
  it.each([
    ["fee", { omit: ["fee"] }, "missing_fee"],
    ["instructions", { omit: ["instructions"] }, "missing_instructions"],
    ["inner instructions", { omit: ["innerInstructions"] }, "missing_instructions"],
  ] as const)("missing %s is insufficient evidence", async (_l, over, reason) => {
    expect(await run({ omit: [...over.omit] })).toEqual({ kind: "insufficient_evidence", reason });
  });
  it("missing pre token balances never reads as a zero starting balance", async () => {
    // The recipient already held 5 USDC. Without the pre list the whole balance would look newly received.
    const tx = await finalizedTx({ signature: SIG, usdcBefore: "5000000", usdcAfter: "5000000" });
    tx.meta!.preTokenBalances = null;
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "insufficient_evidence", reason: "missing_balances" });
    delete tx.meta!.preTokenBalances;
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "insufficient_evidence", reason: "missing_balances" });
  });
  it("missing post token balances is insufficient evidence", async () => {
    const tx = await finalizedTx({ signature: SIG });
    tx.meta!.postTokenBalances = null;
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "insufficient_evidence", reason: "missing_balances" });
  });
  it("missing payer lamport balances is insufficient evidence", async () => {
    const tx = await finalizedTx({ signature: SIG });
    tx.meta!.preBalances = [];
    tx.meta!.postBalances = [];
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "insufficient_evidence", reason: "missing_balances" });
  });
  it("a transaction body without meta is not verified", async () => {
    const tx = await finalizedTx({ signature: SIG });
    tx.meta = null;
    expect(await analyzeFinalizedTransaction(tx, exp())).toMatchObject({ kind: "pending" });
  });
});

describe("SYNTHETIC: unsupported, contradictory and unclassifiable evidence", () => {
  it("an unparsed system program instruction cannot be classified", async () => {
    const unparsed: ParsedInstruction = { programId: "11111111111111111111111111111111", accounts: [PAYER], parsed: undefined };
    expect(await run({ extraInstructions: [unparsed] })).toEqual({ kind: "insufficient_evidence", reason: "unparsed_system_instruction" });
  });
  it("a system transfer with unreadable fields cannot be classified", async () => {
    const bad: ParsedInstruction = { program: "system", programId: "11111111111111111111111111111111", parsed: { type: "transfer", info: { source: PAYER, destination: UNRELATED, lamports: "lots" } } };
    expect(await run({ extraInstructions: [bad] })).toEqual({ kind: "insufficient_evidence", reason: "unparsed_system_instruction" });
  });
  it("USDC credited while the payer's input did not fall is contradictory", async () => {
    expect(await run({ payerLamportsBefore: 5, payerLamportsAfter: 5 })).toEqual({ kind: "mismatch", reason: "input_mismatch" });
    expect(await run({ ...spl, inputBefore: "1000", inputAfter: "1000" }, splExp)).toEqual({ kind: "mismatch", reason: "input_mismatch" });
  });
  it("a spend above the order authorization is rejected, one unit over included", async () => {
    expect(await run({ swapLamports: 100_000_001 })).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
  });
  it("a token other than the input leaving the payer is rejected", async () => {
    const tx = await finalizedTx({ signature: SIG, ...spl });
    tx.meta!.preTokenBalances!.push({ accountIndex: 2, mint: addr(44), owner: PAYER, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: "10", decimals: 6 } });
    tx.meta!.postTokenBalances!.push({ accountIndex: 2, mint: addr(44), owner: PAYER, programId: TOKEN_PROGRAM, uiTokenAmount: { amount: "0", decimals: 6 } });
    expect(await analyzeFinalizedTransaction(tx, exp(splExp))).toEqual({ kind: "mismatch", reason: "unrelated_token_debit" });
  });
  it("a transaction with no token balances at all cannot be classified as a payment", async () => {
    const tx = await finalizedTx({ signature: SIG });
    tx.meta!.preTokenBalances = [];
    tx.meta!.postTokenBalances = [];
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "mismatch", reason: "destination_missing" });
  });
  it("a payer that does not appear in the transaction is not verified", async () => {
    expect(await run({}, { payerWallet: addr(88) })).toEqual({ kind: "mismatch", reason: "payer_not_signer" });
  });
});

describe("SYNTHETIC: RPC availability is not a verdict", () => {
  const rpcFor = (body: unknown, status = 200) => new HttpSolanaRpc("https://rpc.invalid", (async () => new Response(JSON.stringify(body), { status })) as typeof fetch);
  it("an unsupported transaction version error (-32015) is an RPC error the service reports as verification unavailable, never a failure or Paid", async () => {
    const rpc = rpcFor({ jsonrpc: "2.0", id: 1, error: { code: -32015, message: "Transaction version (1) is not supported by the requested client." } });
    await expect(rpc.getFinalizedTransaction(SIG)).rejects.toMatchObject({ code: "rpc_error" });
    await expect(rpc.getFinalizedTransaction(SIG)).rejects.toBeInstanceOf(RpcError);
  });
  it("a rate limit response is unavailable, not a verdict", async () => {
    await expect(rpcFor({}, 429).getFinalizedTransaction(SIG)).rejects.toMatchObject({ code: "unavailable" });
  });
  it("a null transaction body is pending, not a failure", async () => {
    const rpc = {
      getSignatureStatus: async () => ({ confirmationStatus: "finalized" as const, err: null }),
      getFinalizedTransaction: async () => null,
    } as never;
    expect(await verifyFinalizedPayment(rpc, exp())).toEqual({ kind: "pending", confirmationStatus: "finalized" });
  });
});
