import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { ASSOCIATED_TOKEN_PROGRAM, deriveAta } from "@/lib/solana/ata";
import { buildUsdcTransfer } from "@/lib/solana/transfer";
import { parseTransaction, signedBy } from "@/lib/solana/transaction";
import { analyzeRefundTransaction, verifyFinalizedRefund, type RefundExpectation } from "@/lib/solana/verify-refund";
import type { SolanaRpc } from "@/lib/solana/rpc";
import { addr, BLOCKHASH, OTHER, PAYER, RECIPIENT, refundTx, sigOf, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const SIG = sigOf(7);
const base = { sender: RECIPIENT, recipient: PAYER, usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, amountBaseUnits: 2_500_000n, decimals: 6, recentBlockhash: BLOCKHASH };

describe("buildUsdcTransfer", () => {
  it("builds a legacy transaction with one empty merchant signature and a TransferChecked to the payer ATA", async () => {
    const r = await buildUsdcTransfer({ ...base, createRecipientAta: false });
    const tx = parseTransaction(r.transactionBase64);
    expect(tx.version).toBe("legacy");
    expect(tx.numRequiredSignatures).toBe(1);
    expect(tx.accountKeys[0]).toBe(RECIPIENT);
    expect(signedBy(tx, RECIPIENT)).toBe(false);
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    expect(r.destinationAta).toBe(await deriveAta(PAYER, TOKEN_PROGRAM, USDC));
    expect(r.sourceAta).toBe(await deriveAta(RECIPIENT, TOKEN_PROGRAM, USDC));
    expect(tx.accountKeys).toEqual([RECIPIENT, r.sourceAta, r.destinationAta, USDC, TOKEN_PROGRAM]);
    // message tail: 1 instruction, program index 4, 4 accounts [src, mint, dst, authority], 10 bytes of data
    const m = Buffer.from(tx.messageBytes);
    const ixStart = m.length - (1 + 1 + 1 + 4 + 1 + 10);
    expect([...m.subarray(ixStart, ixStart + 7)]).toEqual([1, 4, 4, 1, 3, 2, 0]);
    expect(m[ixStart + 7]).toBe(10);
    expect(m[ixStart + 8]).toBe(12);
    expect(m.readBigUInt64LE(ixStart + 9)).toBe(2_500_000n);
    expect(m[ixStart + 17]).toBe(6);
  });

  it("adds an idempotent ATA creation funded by the merchant when the payer has no USDC account", async () => {
    const r = await buildUsdcTransfer({ ...base, createRecipientAta: true });
    const tx = parseTransaction(r.transactionBase64);
    expect(tx.accountKeys).toEqual([RECIPIENT, r.sourceAta, r.destinationAta, PAYER, USDC, TOKEN_PROGRAM, "11111111111111111111111111111111", ASSOCIATED_TOKEN_PROGRAM]);
    const m = Buffer.from(tx.messageBytes);
    // header: 1 signer, 0 readonly signed, 5 readonly unsigned
    expect([...m.subarray(0, 3)]).toEqual([1, 0, 5]);
    const afterBlockhash = 3 + 1 + tx.accountKeys.length * 32 + 32;
    expect(m[afterBlockhash]).toBe(2);
    // first instruction: ATA program (index 7), 6 accounts, data [1]
    expect([...m.subarray(afterBlockhash + 1, afterBlockhash + 1 + 1 + 1 + 6 + 2)]).toEqual([7, 6, 0, 2, 3, 4, 6, 5, 1, 1]);
  });

  it("rejects zero, oversize and self refunds", async () => {
    await expect(buildUsdcTransfer({ ...base, amountBaseUnits: 0n, createRecipientAta: false })).rejects.toThrow("invalid_amount");
    await expect(buildUsdcTransfer({ ...base, amountBaseUnits: 1n << 64n, createRecipientAta: false })).rejects.toThrow("invalid_amount");
    await expect(buildUsdcTransfer({ ...base, recipient: RECIPIENT, createRecipientAta: false })).rejects.toThrow("same_wallet");
  });

  it("derives keys that decode to 32 bytes", async () => {
    const r = await buildUsdcTransfer({ ...base, createRecipientAta: false });
    expect(bs58.decode(r.destinationAta)).toHaveLength(32);
  });
});

const exp = (over: Partial<RefundExpectation> = {}): RefundExpectation => ({
  signature: SIG,
  merchantWallet: RECIPIENT,
  recipientWallet: PAYER,
  usdcMint: USDC,
  usdcTokenProgram: TOKEN_PROGRAM,
  amountBaseUnits: 2_000_000n,
  recentBlockhash: BLOCKHASH,
  ...over,
});

describe("analyzeRefundTransaction", () => {
  it("verifies an exact finalized transfer from the merchant to the payer wallet", async () => {
    const tx = await refundTx({ signature: SIG, amount: 2_000_000n });
    expect(await analyzeRefundTransaction(tx, exp())).toEqual({ kind: "verified", receivedBaseUnits: 2_000_000n });
  });

  it("reports a failed on chain transaction", async () => {
    const tx = await refundTx({ signature: SIG, amount: 2_000_000n, err: { InstructionError: [0, "Custom"] } });
    expect(await analyzeRefundTransaction(tx, exp())).toEqual({ kind: "failed_onchain" });
  });

  it.each([
    ["a different signature", { signature: sigOf(9), amount: 2_000_000n }, "signature_mismatch"],
    ["an unsigned merchant", { amount: 2_000_000n, merchantSigner: false }, "merchant_not_signer"],
    ["a different blockhash", { amount: 2_000_000n, blockhash: addr(99) }, "blockhash_mismatch"],
    ["a destination that is not the payer ATA", { amount: 2_000_000n, destinationKey: addr(40) }, "wrong_destination_account"],
    ["the wrong owner at the payer ATA", { amount: 2_000_000n, destinationOwner: OTHER }, "destination_missing"],
    ["less than the refund amount", { amount: 1_999_999n }, "amount_mismatch"],
    ["more than the refund amount", { amount: 2_000_001n }, "amount_mismatch"],
    ["a merchant balance that did not go down", { amount: 2_000_000n, merchantDebit: 0n }, "source_not_debited"],
  ] as const)("rejects %s", async (_label, over, reason) => {
    const tx = await refundTx({ signature: SIG, ...over });
    const r = await analyzeRefundTransaction(tx, exp());
    expect(r).toMatchObject({ kind: "mismatch", reason });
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
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 1n }),
    ...over,
  };
}

describe("verifyFinalizedRefund", () => {
  it("is not found for an unknown signature", async () => {
    expect(await verifyFinalizedRefund(rpc(), exp())).toEqual({ kind: "not_found" });
  });
  it.each(["processed", "confirmed"] as const)("never verifies a %s transaction", async (confirmationStatus) => {
    const r = await verifyFinalizedRefund(rpc({ getSignatureStatus: async () => ({ confirmationStatus, err: null }) }), exp());
    expect(r).toEqual({ kind: "pending", confirmationStatus });
  });
  it("verifies a finalized matching transaction", async () => {
    const tx = await refundTx({ signature: SIG, amount: 2_000_000n });
    const r = await verifyFinalizedRefund(
      rpc({ getSignatureStatus: async () => ({ confirmationStatus: "finalized", err: null }), getFinalizedTransaction: async () => tx }),
      exp(),
    );
    expect(r.kind).toBe("verified");
  });
});
