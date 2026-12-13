import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./mint-policy";
import { SYSTEM_PROGRAM } from "./transfer";

/** What the chain says about an address, without its data. */
export interface AccountOwnerInfo {
  owner: string;
  executable: boolean;
}

export interface AddressInfoReader {
  /** Owner program and executable flag of an account. Null when the account does not exist. */
  getAccountOwnerInfo(address: string): Promise<AccountOwnerInfo | null>;
}

export type AddressRejection = "program" | "token_account" | "not_wallet";

export type AddressSafety = { ok: true; exists: boolean } | { ok: false; reason: AddressRejection };

export const ADDRESS_REJECTION_MESSAGES: Record<AddressRejection, string> = {
  program: "That address is a program, not a wallet. Paydeck cannot send to it.",
  token_account: "That address is a token account or a token, not a wallet. Paste the owner's wallet address instead.",
  not_wallet: "That address is not a regular wallet account, so Paydeck cannot send to it.",
};

/**
 * Decides whether an address may receive a payment. A wallet is a system owned, non executable account, or an
 * address with no account yet (a fresh wallet). Programs, executable accounts, SPL Token and Token-2022
 * accounts and mints, and every account owned by any other program are rejected. Throws (RpcError) when the
 * chain cannot be read: the caller must fail closed, never treat an unreadable address as safe.
 */
export async function classifyRecipientAddress(reader: AddressInfoReader, address: string): Promise<AddressSafety> {
  const info = await reader.getAccountOwnerInfo(address);
  if (info === null) return { ok: true, exists: false };
  if (info.executable) return { ok: false, reason: "program" };
  if (info.owner === TOKEN_PROGRAM || info.owner === TOKEN_2022_PROGRAM) return { ok: false, reason: "token_account" };
  if (info.owner !== SYSTEM_PROGRAM) return { ok: false, reason: "not_wallet" };
  return { ok: true, exists: true };
}
