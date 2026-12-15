import "server-only";
import { WRAPPED_SOL_MINT } from "@/lib/solana/ata";
import type { ReceiptView } from "@/lib/invoices/types";
import { shortAddress, type ReceiptPayment, type TokenInfo } from "@/lib/receipt/model";
import { mintDecimals, tokenIdentities, usdcLogoUrl } from "@/server/market";

export interface ReceiptTokens {
  input: TokenInfo | null;
  output: TokenInfo;
  /** CoinGecko logo of the received token for the page. Files fetch it server side through `receiptLogoDataUrl` and fall back to a letter badge. */
  logoUrl: string | null;
}

const known = (mint: string, usdcMint: string): TokenInfo | null =>
  mint === usdcMint ? { symbol: "USDC", decimals: 6 } : mint === WRAPPED_SOL_MINT ? { symbol: "SOL", decimals: 9 } : null;

async function attempt<T>(f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch {
    return null;
  }
}

/**
 * Symbol and decimals of the received token and of the paying token. Saved payment details win, then SOL and USDC,
 * and only then one CoinGecko batch call and one RPC call for what is still missing. A failed lookup leaves the short
 * mint and no decimals, so no amount is invented.
 */
export async function resolveReceiptTokens(view: ReceiptView, usdcMint: string, withLogo: boolean): Promise<ReceiptTokens> {
  const p = view.payment as ReceiptPayment;
  const converted = p.input_mint !== p.output_mint;
  let output: TokenInfo | null = known(p.output_mint, usdcMint);
  let input: TokenInfo | null = null;
  if (converted) {
    const k = known(p.input_mint, usdcMint);
    input = {
      symbol: p.input_symbol || k?.symbol || shortAddress(p.input_mint),
      decimals: p.input_decimals ?? k?.decimals ?? null,
    };
  }
  const needIdentity = [...(output ? [] : [p.output_mint]), ...(input && !p.input_symbol && !known(p.input_mint, usdcMint) ? [p.input_mint] : [])];
  const needDecimals = [...(output ? [] : [p.output_mint]), ...(input && input.decimals === null ? [p.input_mint] : [])];
  const [ids, decs] = await Promise.all([
    needIdentity.length ? attempt(() => tokenIdentities([...new Set(needIdentity)])) : null,
    needDecimals.length ? attempt(() => mintDecimals([...new Set(needDecimals)])) : null,
  ]);
  if (!output) output = { symbol: ids?.get(p.output_mint)?.symbol || shortAddress(p.output_mint), decimals: decs?.get(p.output_mint) ?? null };
  if (input && input.decimals === null) input = { ...input, decimals: decs?.get(p.input_mint) ?? null };
  if (input && !p.input_symbol && !known(p.input_mint, usdcMint)) input = { ...input, symbol: ids?.get(p.input_mint)?.symbol || input.symbol };
  let logoUrl: string | null = null;
  if (withLogo) logoUrl = p.output_mint === usdcMint ? await attempt(() => usdcLogoUrl(p.output_mint)) : (ids?.get(p.output_mint)?.imageUrl ?? null);
  return { input, output, logoUrl };
}
