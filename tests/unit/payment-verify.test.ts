import { describe, expect, it, vi } from "vitest";
import { deriveAta } from "@/lib/solana/ata";
import type { SolanaRpc } from "@/lib/solana/rpc";
import { analyzeFinalizedTransaction, locateSignatureByBlockhash, verifyFinalizedPayment, type VerificationExpectation } from "@/lib/solana/verify-payment";
import { WSOL } from "../fixtures/jupiter";
import { addr, BLOCKHASH, BONK, finalizedTx, OTHER, PAYER, RECIPIENT, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const SIG = sigOf(3);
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

describe("ATA derivation", () => {
  it("matches a known associated token account address", async () => {
    // Derived with the reference PDA algorithm for these inputs and cross-checked against @solana/addresses.
    expect(await deriveAta("GkwFnmMDvn3HGMpJpWBg8tgJxr3NxNvg3AXxvXVPbRGJ", TOKEN_PROGRAM, USDC)).toBe("GWWjoZ2bZikAhhMAH5V3Mp6goHqnWAT6KqCZSHmqtoZ");
  });
});

describe("analyzeFinalizedTransaction (amounts come from on-chain balances)", () => {
  it("verifies a swap and derives the received USDC from pre/post balances, not from any reported value", async () => {
    const tx = await finalizedTx({ signature: SIG, usdcBefore: "1000000", usdcAfter: "6500000" });
    expect(await analyzeFinalizedTransaction(tx, exp())).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 5_500_000n, inputSpentBaseUnits: 100_000_000n });
  });

  it("treats a created ATA (no pre balance) as zero before", async () => {
    const tx = await finalizedTx({ signature: SIG, usdcBefore: null, usdcAfter: "42" });
    expect(await analyzeFinalizedTransaction(tx, exp())).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 42n });
  });

  it("checks SPL input spend against the order amount", async () => {
    const e = exp({ inputMint: BONK, inputAmountBaseUnits: 1000n });
    expect(await analyzeFinalizedTransaction(await finalizedTx({ signature: SIG, inputMint: BONK }), e)).toMatchObject({ kind: "verified", inputSpentBaseUnits: 1000n });
    expect(await analyzeFinalizedTransaction(await finalizedTx({ signature: SIG, inputMint: BONK, inputBefore: "5000" }), e)).toEqual({ kind: "mismatch", reason: "input_exceeds_authorized" });
    expect(await analyzeFinalizedTransaction(await finalizedTx({ signature: SIG, inputMint: BONK, inputBefore: "5", inputAfter: "5" }), e)).toEqual({ kind: "mismatch", reason: "input_mismatch" });
  });

  it("flags a payer lamport balance that did not decrease for SOL input", async () => {
    const tx = await finalizedTx({ signature: SIG, payerLamportsBefore: 5, payerLamportsAfter: 5 });
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "mismatch", reason: "input_mismatch" });
  });

  it("reports a failed on-chain execution", async () => {
    expect(await analyzeFinalizedTransaction(await finalizedTx({ signature: SIG, err: { InstructionError: [0, "Custom"] } }), exp())).toEqual({ kind: "failed_onchain" });
  });

  it.each([
    ["a different recipient wallet", { recipient: OTHER }, "wrong_destination_account"],
    ["a destination that is not the recipient ATA", { destinationKey: addr(40) }, "wrong_destination_account"],
    ["the wrong mint at the ATA", { destinationMint: addr(41) }, "destination_missing"],
    ["the wrong owner at the ATA", { destinationOwner: OTHER }, "destination_missing"],
    ["no USDC received", { usdcBefore: "5000000", usdcAfter: "5000000" }, "no_usdc_received"],
    ["a balance decrease", { usdcBefore: "9", usdcAfter: "1" }, "no_usdc_received"],
    ["a payer that did not sign", { payerSigner: false }, "payer_not_signer"],
    ["a different blockhash", { blockhash: addr(99) }, "blockhash_mismatch"],
    ["a different signature", { signature: sigOf(9) }, "signature_mismatch"],
  ] as const)("rejects %s", async (_label, over, reason) => {
    const tx = await finalizedTx({ signature: SIG, ...over });
    // recipient override changes the fixture's ATA, while the expectation keeps the server resolved recipient
    expect(await analyzeFinalizedTransaction(tx, exp())).toEqual({ kind: "mismatch", reason });
  });
});

function rpc(over: Partial<SolanaRpc> = {}): SolanaRpc {
  return {
    getSignatureStatus: async () => null,
    getFinalizedTransaction: async () => null,
    isBlockhashValid: async () => true,
    getRecentSignatures: async () => [],
    accountExists: async () => true,
    getMinimumBalanceForRentExemption: async () => 2_039_280n,
    getEpoch: async () => 700n,
    getBalance: async () => 1_000_000_000n,
    getFeeForMessage: async () => 5_000n,
    getTokenAccount: async () => null,
    getAddressLookupTable: async () => null,
    sendTransaction: async () => { throw new Error("not used"); },
    getLatestBlockhash: async () => ({ blockhash: addr(21), lastValidBlockHeight: 1n }),
    ...over,
  };
}

describe("verifyFinalizedPayment (finalized commitment only)", () => {
  it("returns not_found when the signature is unknown", async () => {
    expect(await verifyFinalizedPayment(rpc(), exp())).toEqual({ kind: "not_found" });
  });

  it.each(["processed", "confirmed"] as const)("never verifies a %s transaction", async (confirmationStatus) => {
    const getFinalizedTransaction = vi.fn();
    const r = await verifyFinalizedPayment(rpc({ getSignatureStatus: async () => ({ confirmationStatus, err: null }), getFinalizedTransaction }), exp());
    expect(r).toEqual({ kind: "pending", confirmationStatus });
    expect(getFinalizedTransaction).not.toHaveBeenCalled();
  });

  it("stays pending when finalized but the transaction body is not served yet", async () => {
    const r = await verifyFinalizedPayment(rpc({ getSignatureStatus: async () => ({ confirmationStatus: "finalized", err: null }) }), exp());
    expect(r).toMatchObject({ kind: "pending" });
  });

  it("verifies once finalized", async () => {
    const tx = await finalizedTx({ signature: SIG });
    const r = await verifyFinalizedPayment(rpc({ getSignatureStatus: async () => ({ confirmationStatus: "finalized", err: null }), getFinalizedTransaction: async () => tx }), exp());
    expect(r).toMatchObject({ kind: "verified", actualUsdcBaseUnits: 5_000_000n });
  });
});

describe("locateSignatureByBlockhash", () => {
  it("finds the payer's transaction by order blockhash and is bounded", async () => {
    const a = await finalizedTx({ signature: sigOf(1), blockhash: addr(50) });
    const b = await finalizedTx({ signature: sigOf(2) });
    const lookups = vi.fn(async (s: string) => (s === sigOf(1) ? a : b));
    const r = rpc({ getRecentSignatures: async () => [sigOf(1), sigOf(2)], getFinalizedTransaction: lookups });
    expect(await locateSignatureByBlockhash(r, PAYER, BLOCKHASH)).toBe(sigOf(2));
    expect(await locateSignatureByBlockhash(rpc({ getRecentSignatures: async () => [sigOf(1)], getFinalizedTransaction: async () => a }), PAYER, BLOCKHASH)).toBeNull();
  });
});
