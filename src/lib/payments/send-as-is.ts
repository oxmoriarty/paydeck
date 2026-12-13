import { FRESH_MAX_MS } from "../market/config";
import { formatDecimal } from "../market/decimal";
import { REASON_TEXT, type RejectionCode } from "../market/eligibility";
import type { MarketService } from "../market/service";
import { deriveAta, WRAPPED_SOL_MINT } from "../solana/ata";
import { SPL_TOKEN_ACCOUNT_SIZE } from "../solana/ata";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, hasTransferFeeExtension } from "../solana/mint-policy";
import { RpcError, type SolanaRpc } from "../solana/rpc";
import { parseTransaction } from "../solana/transaction";
import { effectiveTransferFee, grossAmountForNet, type TransferFee } from "../solana/transfer-fee";
import { buildSolTransfer, buildUsdcTransfer, type TransferExtras } from "../solana/transfer";
import { SOL_SAFETY_MARGIN_LAMPORTS, solShortfallMessage } from "./direct-usdc";
import type { QuoteBreakdown } from "./quote";
import type { Failure } from "./service";

/** Router label of a direct transfer of the exact token the payer chose (Send as is). No swap provider is involved. */
export const DIRECT_TOKEN_ROUTER = "direct_token";

/** Size of a Token-2022 token account with the ImmutableOwner and TransferFeeAmount extensions. Upper bound for ATA rent. */
export const TOKEN_2022_ACCOUNT_SIZE_WITH_EXTENSIONS = 182;

export interface SendAsIsDeps {
  rpc: Pick<SolanaRpc, "getTokenAccount" | "accountExists" | "getLatestBlockhash" | "getBalance" | "getFeeForMessage" | "getMinimumBalanceForRentExemption" | "getEpoch">;
  market: Partial<Pick<MarketService, "snapshot" | "inspectMints">>;
  config: { transferFeeSupport?: boolean };
  now?: () => number;
}

export interface SendAsIsToken {
  mint: string;
  /** Native SOL: a System Program transfer, not a token transfer. */
  native: boolean;
  /** Token program for a token. Null for native SOL. */
  program: string | null;
  decimals: number;
  symbol: string | null;
  /** Token-2022 transfer fee in force now, when the mint has one and support is on. */
  transferFee: TransferFee | null;
  priceUsd: string;
}

export type SendAsIsInspection = { ok: true; token: SendAsIsToken } | { ok: false; reasons: RejectionCode[]; unavailable?: boolean };

const reject = (...reasons: RejectionCode[]): SendAsIsInspection => ({ ok: false, reasons });

/**
 * The rules for sending a token as is. Only these checks apply: a current CoinGecko price (needed to turn the typed
 * fiat amount into a token amount), the on-chain mint state with the Token-2022 policy (transfer hooks, confidential
 * transfers, non-transferable and unknown extensions are rejected; a transfer fee only with TOKEN_2022_TRANSFER_FEE_SUPPORT
 * on). There is no route, liquidity, volume or price impact check, because nothing is swapped.
 */
export async function inspectSendAsIs(deps: SendAsIsDeps, mint: string): Promise<SendAsIsInspection> {
  const { market, rpc } = deps;
  if (!market.snapshot || !market.inspectMints) return { ok: false, reasons: ["MARKET_UNAVAILABLE"], unavailable: true };
  const now = deps.now ? deps.now() : Date.now();
  let snap;
  try {
    snap = await market.snapshot(mint, FRESH_MAX_MS);
  } catch {
    return { ok: false, reasons: ["MARKET_UNAVAILABLE"], unavailable: true };
  }
  if (!snap) return { ok: false, reasons: ["MARKET_UNAVAILABLE"], unavailable: true };
  if (snap.malformed) return reject("DATA_MALFORMED");
  if (snap.priceUsd === null || snap.priceUsd <= 0n) return reject("PRICE_MISSING");
  if (now - snap.fetchedAt > FRESH_MAX_MS) return reject("PRICE_STALE");
  const priceUsd = formatDecimal(snap.priceUsd, 12);

  if (mint === WRAPPED_SOL_MINT) {
    return { ok: true, token: { mint, native: true, program: null, decimals: 9, symbol: snap.symbol ?? "SOL", transferFee: null, priceUsd } };
  }

  let inspection;
  try {
    inspection = (await market.inspectMints([mint], true)).get(mint) ?? null;
  } catch {
    inspection = null;
  }
  if (!inspection) return { ok: false, reasons: ["MINT_CHECK_UNAVAILABLE"], unavailable: true };
  if (inspection.rejections.length > 0) return reject(...inspection.rejections);
  if (inspection.decimals === null) return reject("MINT_CHECK_UNAVAILABLE");
  if (snap.decimals !== null && snap.decimals !== inspection.decimals) return reject("DECIMALS_MISMATCH");
  const program = inspection.program === "token" ? TOKEN_PROGRAM : inspection.program === "token-2022" ? TOKEN_2022_PROGRAM : null;
  if (!program) return reject("PROGRAM_UNSUPPORTED");

  let transferFee: TransferFee | null = null;
  if (hasTransferFeeExtension(inspection)) {
    const schedule = inspection.transferFeeSchedule ?? null;
    if (!deps.config.transferFeeSupport || !schedule) return reject("EXT_TRANSFER_FEE");
    try {
      transferFee = effectiveTransferFee(schedule, await rpc.getEpoch());
    } catch (e) {
      if (e instanceof RpcError) return { ok: false, reasons: ["EXT_TRANSFER_FEE"], unavailable: true };
      throw e;
    }
  }
  return { ok: true, token: { mint, native: false, program, decimals: inspection.decimals, symbol: snap.symbol, transferFee, priceUsd } };
}

/** User facing text for a failed inspection. */
export const sendAsIsRejectionText = (reasons: RejectionCode[]) => REASON_TEXT[reasons[0]] ?? "This token cannot be sent as is.";

export const SOL_BELOW_MINIMUM_MESSAGE = "This amount is too small to send to a wallet that has no SOL yet. Send a larger amount.";

const fail = (status: number, error: string, message: string, reasons?: Failure["reasons"], detail?: Failure["detail"]): Failure => ({ ok: false, status, error, message, reasons, detail });
const busy = () => fail(503, "chain_unavailable", "The network is busy. Try again shortly.");

export interface SendAsIsPrepared {
  ok: true;
  transactionBase64: string;
  blockhash: string;
  lastValidBlockHeight: bigint;
  /** What the payer's wallet is debited in the token: the amount plus any Token-2022 transfer fee. */
  grossBaseUnits: bigint;
  networkFeeLamports: bigint;
  accountRentLamports: bigint;
  quote: QuoteBreakdown;
}

/**
 * Builds and checks a direct transfer of exactly `amountBaseUnits` of the chosen token to the recipient wallet.
 * The recipient is meant to receive `amountBaseUnits` (net of any token fee, which the payer adds on top).
 * Paydeck never pays network fees or rent: the payer's SOL must cover the fee, the recipient's new token account
 * (when there is none) and a safety margin, and for SOL itself the amount plus a reserve that keeps the payer account open.
 */
export async function prepareSendAsIsTransfer(
  deps: SendAsIsDeps,
  token: SendAsIsToken,
  p: { payerWallet: string; recipientWallet: string; amountBaseUnits: bigint; extras?: TransferExtras },
): Promise<SendAsIsPrepared | Failure> {
  const { rpc } = deps;
  const symbol = token.symbol ?? "tokens";
  let blockhash: { blockhash: string; lastValidBlockHeight: bigint };
  let payerLamports: bigint;

  if (token.native) {
    let recipientLamports: bigint;
    let rentZero: bigint;
    try {
      [blockhash, payerLamports, recipientLamports, rentZero] = await Promise.all([
        rpc.getLatestBlockhash(),
        rpc.getBalance(p.payerWallet),
        rpc.getBalance(p.recipientWallet),
        rpc.getMinimumBalanceForRentExemption(0),
      ]);
    } catch (e) {
      if (e instanceof RpcError) return busy();
      throw e;
    }
    // A wallet that does not exist yet must receive at least the rent exempt minimum or the network refuses the transfer.
    if (recipientLamports + p.amountBaseUnits < rentZero) return fail(422, "amount_below_minimum", SOL_BELOW_MINIMUM_MESSAGE);
    let built;
    try {
      built = buildSolTransfer({ sender: p.payerWallet, recipient: p.recipientWallet, lamports: p.amountBaseUnits, recentBlockhash: blockhash.blockhash, extras: p.extras });
    } catch {
      return fail(422, "amount_invalid", "The amount is not valid.");
    }
    let networkFee: bigint | null;
    try {
      networkFee = await rpc.getFeeForMessage(Buffer.from(parseTransaction(built.transactionBase64).messageBytes).toString("base64"));
    } catch (e) {
      if (e instanceof RpcError) return busy();
      throw e;
    }
    if (networkFee === null) return busy();
    // The reserve keeps the payer account rent exempt after the transfer and covers the fee and a small cushion.
    const required = p.amountBaseUnits + networkFee + SOL_SAFETY_MARGIN_LAMPORTS + rentZero;
    if (payerLamports < required) {
      return fail(422, "insufficient_sol", `Not enough SOL. You need about ${solNeeded(required)} SOL including network fees and a small amount that stays in your wallet.`);
    }
    const amount = p.amountBaseUnits.toString();
    return {
      ok: true,
      transactionBase64: built.transactionBase64,
      blockhash: blockhash.blockhash,
      lastValidBlockHeight: blockhash.lastValidBlockHeight,
      grossBaseUnits: p.amountBaseUnits,
      networkFeeLamports: networkFee,
      accountRentLamports: 0n,
      quote: sendAsIsQuote(token, { amount, gross: amount, networkFee, ataExists: true, rent: 0n, payerLamports, required }),
    };
  }

  const program = token.program as string;
  let gross = p.amountBaseUnits;
  if (token.transferFee) {
    const g = grossAmountForNet(p.amountBaseUnits, token.transferFee);
    if (g === null) return fail(422, "amount_invalid", "The amount is not valid.");
    gross = g;
  }
  if (gross <= 0n || gross > 0xffff_ffff_ffff_ffffn) return fail(422, "amount_invalid", "The amount is not valid.");
  let payerAccount;
  let recipientAtaExists: boolean;
  let rentExempt: bigint;
  try {
    const payerAta = await deriveAta(p.payerWallet, program, token.mint);
    const recipientAta = await deriveAta(p.recipientWallet, program, token.mint);
    [payerAccount, recipientAtaExists, blockhash, payerLamports, rentExempt] = await Promise.all([
      rpc.getTokenAccount(payerAta),
      rpc.accountExists(recipientAta),
      rpc.getLatestBlockhash(),
      rpc.getBalance(p.payerWallet),
      rpc.getMinimumBalanceForRentExemption(program === TOKEN_2022_PROGRAM ? TOKEN_2022_ACCOUNT_SIZE_WITH_EXTENSIONS : SPL_TOKEN_ACCOUNT_SIZE),
    ]);
  } catch (e) {
    if (e instanceof RpcError) return busy();
    throw e;
  }
  const spendable =
    payerAccount !== null && payerAccount.mint === token.mint && payerAccount.owner === p.payerWallet && payerAccount.state === "initialized" && payerAccount.amount >= gross;
  if (!spendable) return fail(422, "insufficient_token", `Your wallet does not have enough ${symbol} for this payment.`, undefined, { requiredInputBaseUnits: gross.toString(), spendableBaseUnits: (payerAccount?.amount ?? 0n).toString() });

  let built;
  try {
    built = await buildUsdcTransfer({
      sender: p.payerWallet,
      recipient: p.recipientWallet,
      usdcMint: token.mint,
      usdcTokenProgram: program,
      amountBaseUnits: gross,
      decimals: token.decimals,
      recentBlockhash: blockhash.blockhash,
      createRecipientAta: !recipientAtaExists,
      extras: p.extras,
    });
  } catch {
    return fail(422, "amount_invalid", "The Solana Pay request is not valid.");
  }
  let networkFee: bigint | null;
  try {
    networkFee = await rpc.getFeeForMessage(Buffer.from(parseTransaction(built.transactionBase64).messageBytes).toString("base64"));
  } catch (e) {
    if (e instanceof RpcError) return busy();
    throw e;
  }
  if (networkFee === null) return busy();
  const accountRent = recipientAtaExists ? 0n : rentExempt;
  const required = networkFee + accountRent + SOL_SAFETY_MARGIN_LAMPORTS;
  if (payerLamports < required) return fail(422, "insufficient_sol", solShortfallMessage(required));
  return {
    ok: true,
    transactionBase64: built.transactionBase64,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
    grossBaseUnits: gross,
    networkFeeLamports: networkFee,
    accountRentLamports: accountRent,
    quote: sendAsIsQuote(token, { amount: p.amountBaseUnits.toString(), gross: gross.toString(), networkFee, ataExists: recipientAtaExists, rent: accountRent, payerLamports, required }),
  };
}

function solNeeded(lamports: bigint): string {
  const micro = (lamports + 999n) / 1000n;
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function sendAsIsQuote(
  token: SendAsIsToken,
  q: { amount: string; gross: string; networkFee: bigint; ataExists: boolean; rent: bigint; payerLamports: bigint; required: bigint },
): QuoteBreakdown {
  const feeAmount = BigInt(q.gross) - BigInt(q.amount);
  return {
    estimate: true,
    direct: true,
    router: DIRECT_TOKEN_ROUTER,
    inputMint: token.mint,
    inputAmountBaseUnits: q.gross,
    // Historical field name. For a Send as is payment this is the token amount the recipient receives, in the token's units.
    expectedOutputUsdcBaseUnits: q.amount,
    minimumOutputUsdcBaseUnits: q.amount,
    slippageBps: null,
    priceImpactPct: null,
    fee: { totalBps: null, mint: null, platformBps: null, platformAmountBaseUnits: null, note: "A direct transfer of the token you chose. There is no swap and no swap fee." },
    network: { signatureFeeLamports: Number(q.networkFee), prioritizationFeeLamports: 0, paidBySender: true },
    ata: { recipientUsdcAccountExists: q.ataExists, rentLamports: q.rent.toString(), jupiterEstimateLamports: null, senderPays: true },
    totalSenderCost: { inputMint: token.mint, inputAmountBaseUnits: q.gross, solLamports: (q.networkFee + q.rent).toString() },
    solCheck: { payerLamports: q.payerLamports.toString(), requiredLamports: q.required.toString(), safetyMarginLamports: SOL_SAFETY_MARGIN_LAMPORTS.toString() },
    ...(token.transferFee && feeAmount > 0n
      ? { tokenTransferFee: { amountBaseUnits: feeAmount.toString(), bps: token.transferFee.bps, maximumFeeBaseUnits: token.transferFee.maximumFee.toString(), intendedNetBaseUnits: q.amount } }
      : {}),
    sendAsIs: {
      mint: token.mint,
      symbol: token.symbol,
      decimals: token.decimals,
      native: token.native,
      hasTransferFee: token.transferFee !== null,
      receivedBaseUnits: q.amount,
    },
  };
}
