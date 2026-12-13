import bs58 from "bs58";
import nacl from "tweetnacl";

export type SiwsPurpose =
  | "signup"
  | "login"
  | "wallet-link"
  | "wallet-replace-old"
  | "wallet-replace-new"
  | "wallet-recovery";

export const CHALLENGE_TTL_SECONDS = 300;

export type SiwsFields = {
  domain: string;
  uri: string;
  address: string;
  purpose: SiwsPurpose;
  nonce: string;
  issuedAt: Date;
  expiresAt: Date;
  chainId?: string;
};

const STATEMENTS: Record<SiwsPurpose, string> = {
  signup: "Link this wallet to your Paydeck account. This does not authorize any payment.",
  login: "Sign in to Paydeck with this wallet. This does not authorize any payment.",
  "wallet-link": "Replace the wallet linked to your Paydeck account. This does not authorize any payment.",
  "wallet-replace-old":
    "Confirm with your CURRENT wallet that you want to replace the wallet linked to your Paydeck account. This does not authorize any payment and costs no fee.",
  "wallet-replace-new":
    "Confirm with the NEW wallet that it is yours and should replace the wallet linked to your Paydeck account. This does not authorize any payment and costs no fee.",
  "wallet-recovery":
    "Prove you control this wallet so it can replace the wallet linked to your Paydeck account after a 48 hour waiting period. This does not authorize any payment and costs no fee.",
};

/**
 * Builds the Sign In With Solana (SIWS) message text. The same function runs on the
 * server for issue and verify so the signed bytes are always rebuilt, never trusted
 * from the client.
 */
export function buildSiwsMessage(f: SiwsFields): string {
  return [
    `${f.domain} wants you to sign in with your Solana account:`,
    f.address,
    "",
    STATEMENTS[f.purpose],
    "",
    `URI: ${f.uri}`,
    "Version: 1",
    `Chain ID: ${f.chainId ?? "mainnet"}`,
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt.toISOString()}`,
    `Expiration Time: ${f.expiresAt.toISOString()}`,
    `Request ID: ${f.purpose}`,
  ].join("\n");
}

export function isValidSolanaAddress(address: string): boolean {
  try {
    return bs58.decode(address).length === 32;
  } catch {
    return false;
  }
}

/** Solana off-chain message signing domain: 0xff followed by "solana offchain". */
const OFFCHAIN_DOMAIN = Uint8Array.from([0xff, ...new TextEncoder().encode("solana offchain")]);

/**
 * Reads a message wrapped in the Solana off-chain message header (version 0): domain, version 0, 32 byte application
 * domain, format, signer count, signers, u16 length, text. Returns the text and the signers listed, or null when the
 * bytes are not exactly that layout. The older short layout without an application domain is not accepted: no wallet is
 * known to produce it for this flow, and accepting it only adds surface.
 */
export function unwrapOffchainMessage(bytes: Uint8Array): { text: string; signers: string[] } | null {
  const d = OFFCHAIN_DOMAIN.length;
  if (bytes.length < d + 1 || !OFFCHAIN_DOMAIN.every((b, i) => bytes[i] === b) || bytes[d] !== 0) return null;
  const u16 = (at: number) => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
  const countAt = d + 1 + 32 + 1;
  const count = bytes[countAt];
  if (count === undefined || bytes[d + 33] > 2) return null;
  const signersEnd = countAt + 1 + 32 * count;
  if (signersEnd + 2 > bytes.length) return null;
  const len = u16(signersEnd);
  if (signersEnd + 2 + len !== bytes.length) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(signersEnd + 2));
    const signers = Array.from({ length: count }, (_, n) => bs58.encode(bytes.subarray(countAt + 1 + 32 * n, countAt + 1 + 32 * (n + 1))));
    return { text, signers };
  } catch {
    return null;
  }
}

/**
 * The off-chain wrapped form a wallet most plausibly signs when the client cannot see the signed bytes (deeplink wallets
 * return only a signature): all zero application domain, format 0, one signer. Signature verification still decides.
 */
export function canonicalOffchainBytes(message: string, address: string): Uint8Array | null {
  const text = new TextEncoder().encode(message);
  let key: Uint8Array;
  try {
    key = bs58.decode(address);
  } catch {
    return null;
  }
  if (key.length !== 32 || text.length > 0xffff || !/^[\x20-\x7e\n]*$/.test(message)) return null;
  return Uint8Array.from([...OFFCHAIN_DOMAIN, 0, ...new Array(32).fill(0), 0, 1, ...key, text.length & 0xff, text.length >> 8, ...text]);
}

/**
 * The bytes the wallet signed, if they are acceptable for this exact message and address: the raw message bytes, or the
 * same text wrapped in the off-chain header (a full layout must list exactly this address as its signer). The text must
 * equal the server built message character for character, so domain, address, nonce and expiry binding is unchanged.
 */
export function acceptedSignedBytes(message: string, address: string, signed?: Uint8Array): Uint8Array | null {
  const raw = new TextEncoder().encode(message);
  if (!signed || (signed.length === raw.length && signed.every((b, i) => b === raw[i]))) return raw;
  const wrapped = unwrapOffchainMessage(signed);
  if (!wrapped || wrapped.text !== message) return null;
  if ((wrapped.signers.length !== 1 || wrapped.signers[0] !== address)) return null;
  return signed;
}

/** Decodes the `signedMessage` a client sends (base64). Null for anything that is not base64. */
export function decodeSignedMessage(base64: string | undefined): Uint8Array | undefined | null {
  if (base64 === undefined) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/**
 * Verifies an Ed25519 signature (base58 encoded) over the exact message bytes, or over the same message text wrapped in the
 * off-chain header when `signedMessage` (base64, what the wallet reports it signed) says so.
 */
export function verifySiwsSignature(message: string, signatureBase58: string, address: string, signedMessage?: string): boolean {
  try {
    const decoded = decodeSignedMessage(signedMessage);
    if (decoded === null) return false;
    const bytes = acceptedSignedBytes(message, address, decoded);
    if (!bytes) return false;
    const signature = bs58.decode(signatureBase58);
    const publicKey = bs58.decode(address);
    if (signature.length !== 64 || publicKey.length !== 32) return false;
    if (nacl.sign.detached.verify(bytes, signature, publicKey)) return true;
    // No signedMessage (deeplink wallets return only a signature): also try the canonical off-chain wrapped form.
    const wrapped = decoded === undefined ? canonicalOffchainBytes(message, address) : null;
    return !!wrapped && nacl.sign.detached.verify(wrapped, signature, publicKey);
  } catch {
    return false;
  }
}
