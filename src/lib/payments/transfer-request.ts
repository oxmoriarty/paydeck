import { WRAPPED_SOL_MINT, deriveAta } from "../solana/ata";
import { parseTransferRequest, TRANSFER_REQUEST_MESSAGES, type TransferRequest } from "../solana/solana-pay";
import { RpcError } from "../solana/rpc";
import { grossAmountForNet } from "../solana/transfer-fee";
import { toBaseUnits, fromBaseUnitsString } from "./amount";
import { SOL_SAFETY_MARGIN_LAMPORTS } from "./direct-usdc";
import { inspectSendAsIs, sendAsIsRejectionText, type SendAsIsToken } from "./send-as-is";
import { resolveAddressRecipient, type ResolvedAddressRecipient, type TargetDeps } from "./targets";
import type { Failure } from "./service";

const USDC_DECIMALS = 6;

export interface ResolvedTransferRequest {
  /** The recipient, checked like a pasted address. `reference` is the signed addressReference for the order. */
  recipient: ResolvedAddressRecipient;
  token: { mint: string; symbol: string | null; decimals: number; native: boolean };
  /** The exact amount the recipient must get, in base units of `token`. Never converted. */
  amountBaseUnits: string;
  /** The requested amount in whole units, as a plain decimal. */
  amountText: string;
  references: string[];
  memo: string | null;
  /** Untrusted display text. */
  label: string | null;
  message: string | null;
}

const fail = (status: number, error: string, message: string): Failure => ({ ok: false, status, error, message });

/**
 * Validates a Solana Pay transfer request for a signed in payer with a verified wallet and returns everything the
 * checkout needs to prefill and lock the payment: the recipient (wallet address safety applies), the token with its
 * real decimals, the exact amount in base units and the references and memo. The amount is a token amount, so no fiat
 * conversion and no price are involved for USDC or SOL; any other token needs a current CoinGecko price entry only to
 * pass the same Send as is token rules (mint state, Token-2022 policy). The payer must hold enough of the requested
 * token: otherwise the request is blocked with the reason.
 */
export async function resolveTransferRequest(
  deps: TargetDeps,
  payer: { userId: string; wallet: string },
  uri: string,
): Promise<{ ok: true; transfer: ResolvedTransferRequest } | Failure> {
  const parsed = parseTransferRequest(uri);
  if (!parsed.ok) return fail(422, parsed.error, TRANSFER_REQUEST_MESSAGES[parsed.error]);
  const req: TransferRequest = parsed.request;
  if (req.references.includes(payer.wallet)) return fail(422, "reference_invalid", TRANSFER_REQUEST_MESSAGES.reference_invalid);

  const recipient = await resolveAddressRecipient(deps, payer, req.recipient);
  if (!recipient.ok) return recipient;

  const { payments } = deps;
  const mint = req.splToken ?? WRAPPED_SOL_MINT;
  let token: { mint: string; symbol: string | null; decimals: number; native: boolean };
  let sendAs: SendAsIsToken | null = null;
  if (mint === payments.config.usdcMint) {
    token = { mint, symbol: "USDC", decimals: USDC_DECIMALS, native: false };
  } else {
    const inspected = await inspectSendAsIs(payments, mint);
    if (!inspected.ok) {
      if (inspected.unavailable) return fail(503, "market_unavailable", "Token data is unavailable right now. Try again shortly.");
      return fail(422, "token_ineligible", `This request is for a token that cannot be sent: ${sendAsIsRejectionText(inspected.reasons)}`);
    }
    sendAs = inspected.token;
    token = { mint, symbol: sendAs.symbol, decimals: sendAs.decimals, native: sendAs.native };
  }
  const symbol = token.symbol ?? "tokens";

  const base = toBaseUnits(req.amount, token.decimals);
  if (base === null) {
    return fail(422, "amount_invalid", `The amount ${req.amount} is not valid for ${symbol}, which allows at most ${token.decimals} decimal places.`);
  }
  if (base > 0xffff_ffff_ffff_ffffn) return fail(422, "amount_invalid", TRANSFER_REQUEST_MESSAGES.amount_invalid);

  // The payer must be able to cover exactly the requested amount (plus any token transfer fee) in the requested token.
  try {
    if (token.native) {
      const lamports = await payments.rpc.getBalance(payer.wallet);
      const need = base + SOL_SAFETY_MARGIN_LAMPORTS;
      if (lamports < need) {
        return fail(422, "insufficient_token", `You need ${fromBaseUnitsString(base.toString(), 9, 9)} SOL plus network fees for this request, but your wallet has ${fromBaseUnitsString(lamports.toString(), 9, 9)} SOL.`);
      }
    } else {
      let gross = base;
      if (sendAs?.transferFee) {
        const g = grossAmountForNet(base, sendAs.transferFee);
        if (g === null) return fail(422, "amount_invalid", TRANSFER_REQUEST_MESSAGES.amount_invalid);
        gross = g;
      }
      let spendable: bigint;
      if (payments.balanceOf) {
        spendable = (await payments.balanceOf(payer.wallet, mint)).spendable;
      } else {
        const program = sendAs?.program ?? payments.config.usdcTokenProgram;
        const account = await payments.rpc.getTokenAccount(await deriveAta(payer.wallet, program, mint));
        spendable = account && account.state === "initialized" ? account.amount : 0n;
      }
      if (spendable < gross) {
        return fail(
          422,
          "insufficient_token",
          `You need ${fromBaseUnitsString(gross.toString(), token.decimals, token.decimals)} ${symbol} for this request, but your wallet has ${fromBaseUnitsString(spendable.toString(), token.decimals, token.decimals)} ${symbol}.`,
        );
      }
    }
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "chain_unavailable", "The network is busy. Try again shortly.");
    throw e;
  }

  return {
    ok: true,
    transfer: {
      recipient: recipient.recipient,
      token,
      amountBaseUnits: base.toString(),
      amountText: fromBaseUnitsString(base.toString(), token.decimals, token.decimals),
      references: req.references,
      memo: req.memo,
      label: req.label,
      message: req.message,
    },
  };
}
