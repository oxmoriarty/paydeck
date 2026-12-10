import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/addresses";

export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
/** Size in bytes of a base SPL token account. Used only to ask the RPC for the rent exempt minimum. */
export const SPL_TOKEN_ACCOUNT_SIZE = 165;

/** Derives the associated token account address for a wallet, token program and mint. */
export async function deriveAta(owner: string, tokenProgram: string, mint: string): Promise<string> {
  const enc = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    seeds: [enc.encode(address(owner)), enc.encode(address(tokenProgram)), enc.encode(address(mint))],
  });
  return ata;
}
