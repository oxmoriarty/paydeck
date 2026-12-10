/**
 * TEST FIXTURES ONLY. The field names and shapes follow the Swap API V2 docs read on 2026-12-10
 * and one real keyless quote-only /order response captured the same day (no taker, no transaction;
 * not a payment and not a Mainnet proof). Values are invented and must never be shown as real quotes.
 */
import { deriveAta } from "@/lib/solana/ata";
import type { OrderResponse } from "@/lib/jupiter/types";
import { BLOCKHASH, buildTx, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC, GAS_PAYER } from "./solana";

export const WSOL = "So11111111111111111111111111111111111111112";

export async function orderFixture(over: Partial<OrderResponse> & { gasless?: boolean; salt?: number; blockhash?: string; inputMint?: string; inAmount?: string; recipient?: string } = {}): Promise<OrderResponse> {
  const ata = await deriveAta(over.recipient ?? RECIPIENT, TOKEN_PROGRAM, USDC);
  const payer = over.taker ?? PAYER;
  const gasless = over.gasless ?? false;
  const keys = gasless ? [GAS_PAYER, payer, ata] : [payer, ata, GAS_PAYER];
  const transaction = buildTx({
    keys,
    numSigs: gasless ? 2 : 1,
    blockhash: over.blockhash ?? BLOCKHASH,
    salt: over.salt,
  });
  return {
    mode: "ultra",
    inputMint: over.inputMint ?? WSOL,
    outputMint: USDC,
    inAmount: over.inAmount ?? "100000000",
    outAmount: "5991920",
    otherAmountThreshold: "5900000",
    swapMode: "ExactIn",
    slippageBps: 50,
    priceImpact: -0.0378,
    feeMint: WSOL,
    feeBps: 2,
    platformFee: { feeBps: 2, feeMint: WSOL, amount: "20000" },
    signatureFeeLamports: 5000,
    signatureFeePayer: gasless ? GAS_PAYER : PAYER,
    prioritizationFeeLamports: 1000,
    prioritizationFeePayer: gasless ? GAS_PAYER : PAYER,
    rentFeeLamports: 0,
    rentFeePayer: null,
    router: "metis",
    transactionVersion: 0,
    transaction,
    lastValidBlockHeight: "400000000",
    requestId: "fixture-request-id-1",
    taker: PAYER,
    ...over,
    recipient: undefined,
  } as OrderResponse;
}
