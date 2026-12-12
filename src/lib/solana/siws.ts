import bs58 from "bs58";
import nacl from "tweetnacl";
import { publicNetwork, siwsChainIdFor } from "./network";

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
    `Chain ID: ${f.chainId ?? siwsChainIdFor(publicNetwork())}`,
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
