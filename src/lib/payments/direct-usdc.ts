import { deriveAta } from "../solana/ata";
import { SPL_TOKEN_ACCOUNT_SIZE } from "../solana/ata";
import { RpcError, type SolanaRpc } from "../solana/rpc";
import { parseTransaction } from "../solana/transaction";
import { buildUsdcTransfer, type TransferExtras } from "../solana/transfer";
import { USDC_DECIMALS } from "../invoices/settlement";
import type { QuoteBreakdown } from "./quote";
import type { Failure } from "./service";

/** Router label of a direct USDC transfer. No swap provider is involved. */
export const DIRECT_ROUTER = "direct_usdc";

/**
 * Small cushion on top of the computed network fee and account rent, so a fee change between the check and
 * the broadcast does not make the transaction fail for lack of SOL. Not a fee estimate and not rent.
 */
export const SOL_SAFETY_MARGIN_LAMPORTS = 10_000n;

export interface DirectUsdcDeps {
  rpc: Pick<SolanaRpc, "getTokenAccount" | "accountExists" | "getLatestBlockhash" | "getBalance" | "getFeeForMessage" | "getMinimumBalanceForRentExemption">;
  config: { usdcMint: string; usdcTokenProgram: string };
}

export interface DirectUsdcPrepared {
  ok: true;
  transactionBase64: string;
  blockhash: string;
  lastValidBlockHeight: bigint;
  recipientAtaExists: boolean;
  networkFeeLamports: bigint;
  /** Rent for the merchant's USDC account. Zero when it already exists. */
  accountRentLamports: bigint;
  quote: QuoteBreakdown;
}

const fail = (status: number, error: string, message: string): Failure => ({ ok: false, status, error, message });

/** SOL text for the shortfall message: rounded UP to 6 places so the amount shown always covers the need. */
export function solNeededText(lamports: bigint): string {
  const micro = (lamports + 999n) / 1000n;
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export const solShortfallMessage = (requiredLamports: bigint) =>
  `You need about ${solNeededText(requiredLamports)} SOL for network fees. Add SOL to your wallet and try again.`;

/**
 * Builds and checks a direct USDC transfer from the payer to the recipient wallet (guest checkout and signed in
 * USDC payers). Reads on chain state only: the payer's USDC account, the merchant's USDC account, the payer's SOL
 * balance, the network fee for the exact message and the rent exempt minimum for a new token account (RPC, never
 * hardcoded). Paydeck never pays network fees: when the payer's SOL does not cover the fee plus any account rent
 * plus the safety margin, no transaction is returned.
 */
export async function prepareDirectUsdcTransfer(
  deps: DirectUsdcDeps,
  p: { payerWallet: string; recipientWallet: string; amountBaseUnits: bigint; extras?: TransferExtras },
): Promise<DirectUsdcPrepared | Failure> {
  const { rpc, config } = deps;
  let payerAccount;
  let recipientAtaExists: boolean;
  let blockhash: { blockhash: string; lastValidBlockHeight: bigint };
  let payerLamports: bigint;
  let rentExempt: bigint;
  try {
    const payerAta = await deriveAta(p.payerWallet, config.usdcTokenProgram, config.usdcMint);
    const recipientAta = await deriveAta(p.recipientWallet, config.usdcTokenProgram, config.usdcMint);
    [payerAccount, recipientAtaExists, blockhash, payerLamports, rentExempt] = await Promise.all([
      rpc.getTokenAccount(payerAta),
      rpc.accountExists(recipientAta),
      rpc.getLatestBlockhash(),
      rpc.getBalance(p.payerWallet),
      rpc.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE),
    ]);
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "chain_unavailable", "The network is busy. Try again shortly.");
    throw e;
  }
  // Spendable USDC: an initialized (not frozen) USDC account owned by the payer with enough balance.
  const spendable =
    payerAccount !== null &&
    payerAccount.mint === config.usdcMint &&
    payerAccount.owner === p.payerWallet &&
    payerAccount.state === "initialized" &&
    payerAccount.amount >= p.amountBaseUnits;
  if (!spendable) return fail(422, "insufficient_usdc", "Your wallet does not have enough USDC for this payment.");

  let built;
  try {
    built = await buildUsdcTransfer({
      sender: p.payerWallet,
      recipient: p.recipientWallet,
      usdcMint: config.usdcMint,
      usdcTokenProgram: config.usdcTokenProgram,
      amountBaseUnits: p.amountBaseUnits,
      decimals: USDC_DECIMALS,
      recentBlockhash: blockhash.blockhash,
      createRecipientAta: !recipientAtaExists,
      extras: p.extras,
    });
  } catch {
    return fail(422, "amount_invalid", "The Solana Pay request is not valid.");
  }

  let networkFee: bigint | null;
  try {
    const message = Buffer.from(parseTransaction(built.transactionBase64).messageBytes).toString("base64");
    networkFee = await rpc.getFeeForMessage(message);
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "chain_unavailable", "The network is busy. Try again shortly.");
    throw e;
  }
  // The fee could not be determined (unknown blockhash). Never guess: the check needs a real number.
  if (networkFee === null) return fail(503, "chain_unavailable", "The network is busy. Try again shortly.");

  const accountRent = recipientAtaExists ? 0n : rentExempt;
  const required = networkFee + accountRent + SOL_SAFETY_MARGIN_LAMPORTS;
  if (payerLamports < required) return fail(422, "insufficient_sol", solShortfallMessage(required));

  const amount = p.amountBaseUnits.toString();
  const quote: QuoteBreakdown = {
    estimate: true,
    direct: true,
    router: DIRECT_ROUTER,
    inputMint: config.usdcMint,
    inputAmountBaseUnits: amount,
    expectedOutputUsdcBaseUnits: amount,
    minimumOutputUsdcBaseUnits: amount,
    slippageBps: null,
    priceImpactPct: null,
    fee: { totalBps: null, mint: null, platformBps: null, platformAmountBaseUnits: null, note: "A direct USDC transfer. There is no swap and no swap fee." },
    network: { signatureFeeLamports: Number(networkFee), prioritizationFeeLamports: 0, paidBySender: true },
    ata: { recipientUsdcAccountExists: recipientAtaExists, rentLamports: accountRent.toString(), jupiterEstimateLamports: null, senderPays: true },
    totalSenderCost: { inputMint: config.usdcMint, inputAmountBaseUnits: amount, solLamports: (networkFee + accountRent).toString() },
    solCheck: { payerLamports: payerLamports.toString(), requiredLamports: required.toString(), safetyMarginLamports: SOL_SAFETY_MARGIN_LAMPORTS.toString() },
  };
  return {
    ok: true,
    transactionBase64: built.transactionBase64,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
    recipientAtaExists,
    networkFeeLamports: networkFee,
    accountRentLamports: accountRent,
    quote,
  };
}
