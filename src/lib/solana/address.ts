import bs58 from "bs58";

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Parses a pasted Solana wallet address. Pure, no I/O. The text must be base58 and decode to exactly 32 bytes.
 * On-curve is not required (PDAs are valid addresses), so no curve check is made. Returns the address
 * unchanged (base58 is case sensitive) or null. Surrounding whitespace is ignored, anything else is rejected.
 */
export function parseSolanaAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!BASE58_ADDRESS.test(text)) return null;
  try {
    return bs58.decode(text).length === 32 ? text : null;
  } catch {
    return null;
  }
}
