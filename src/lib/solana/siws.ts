import bs58 from "bs58";
import nacl from "tweetnacl";

export type SiwsPurpose = "signup" | "login" | "wallet-link";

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

/** Verifies an Ed25519 signature (base58 encoded) over the exact message bytes. */
export function verifySiwsSignature(message: string, signatureBase58: string, address: string): boolean {
  try {
    const signature = bs58.decode(signatureBase58);
    const publicKey = bs58.decode(address);
    if (signature.length !== 64 || publicKey.length !== 32) return false;
    return nacl.sign.detached.verify(new TextEncoder().encode(message), signature, publicKey);
  } catch {
    return false;
  }
}
