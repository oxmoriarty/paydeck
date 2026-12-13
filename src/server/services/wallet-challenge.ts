import { randomUUID } from "node:crypto";
import { hmacHex, randomNonce, sha256Hex } from "@/lib/security/hash";
import {
  buildSiwsMessage,
  CHALLENGE_TTL_SECONDS,
  verifySiwsSignature,
  type SiwsPurpose,
} from "@/lib/solana/siws";

export type ChallengeRow = {
  id: string;
  wallet_address: string;
  nonce_hash: string;
  domain: string;
  purpose: SiwsPurpose;
  user_id: string | null;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
};

export interface ChallengeRepo {
  insert(row: Omit<ChallengeRow, "consumed_at">): Promise<void>;
  find(id: string): Promise<ChallengeRow | null>;
  /** Atomic single use. Returns the row only for the first successful call. */
  consume(args: { id: string; nonceHash: string; address: string; purpose: SiwsPurpose }): Promise<ChallengeRow | null>;
}

export type SiwsConfig = { domain: string; uri: string; secret: string };

/** Nonces are stored as a keyed hash so a database read cannot reveal a usable nonce. */
export function nonceHash(secret: string, nonce: string): string {
  return hmacHex(secret, `siws-nonce:${sha256Hex(nonce)}`);
}

export async function issueChallenge(args: {
  repo: ChallengeRepo;
  config: SiwsConfig;
  address: string;
  purpose: SiwsPurpose;
  userId: string | null;
  now?: Date;
}) {
  const now = args.now ?? new Date();
  const issuedAt = new Date(Math.floor(now.getTime() / 1000) * 1000);
  const expiresAt = new Date(issuedAt.getTime() + CHALLENGE_TTL_SECONDS * 1000);
  const nonce = randomNonce();
  const id = randomUUID();
  await args.repo.insert({
    id,
    wallet_address: args.address,
    nonce_hash: nonceHash(args.config.secret, nonce),
    domain: args.config.domain,
    purpose: args.purpose,
    user_id: args.userId,
    expires_at: expiresAt.toISOString(),
    created_at: issuedAt.toISOString(),
  });
  const message = buildSiwsMessage({
    domain: args.config.domain,
    uri: args.config.uri,
    address: args.address,
    purpose: args.purpose,
    nonce,
    issuedAt,
    expiresAt,
  });
  return { challengeId: id, nonce, message, expiresAt: expiresAt.toISOString() };
}

export type VerifyResult = { ok: true; challenge: ChallengeRow } | { ok: false };

/**
 * Rebuilds the message from stored challenge fields, checks the signature, then
 * consumes the challenge atomically. Any failure returns the same result so callers
 * can give a generic error.
 */
export async function verifyChallenge(args: {
  repo: ChallengeRepo;
  config: SiwsConfig;
  address: string;
  challengeId: string;
  nonce: string;
  signature: string;
  /** Base64 of what the wallet reports it signed. Only needed when it wrapped the message in the off-chain header. */
  signedMessage?: string;
  now?: Date;
  /**
   * Purposes whose challenge is not consumed here. Wallet replacement defers because the
   * replace_wallet SQL function consumes the challenge in the same transaction that swaps the wallet.
   */
  deferConsumeFor?: SiwsPurpose[];
}): Promise<VerifyResult> {
  const now = args.now ?? new Date();
  const row = await args.repo.find(args.challengeId);
  if (!row || row.consumed_at) return { ok: false };
  if (row.wallet_address !== args.address) return { ok: false };
  if (row.domain !== args.config.domain) return { ok: false };
  if (new Date(row.expires_at).getTime() <= now.getTime()) return { ok: false };

  const hash = nonceHash(args.config.secret, args.nonce);
  if (hash !== row.nonce_hash) return { ok: false };

  const message = buildSiwsMessage({
    domain: row.domain,
    uri: args.config.uri,
    address: row.wallet_address,
    purpose: row.purpose,
    nonce: args.nonce,
    issuedAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
  });
  if (!verifySiwsSignature(message, args.signature, args.address, args.signedMessage)) return { ok: false };

  if (args.deferConsumeFor?.includes(row.purpose)) return { ok: true, challenge: row };

  const consumed = await args.repo.consume({
    id: row.id,
    nonceHash: hash,
    address: args.address,
    purpose: row.purpose,
  });
  return consumed ? { ok: true, challenge: consumed } : { ok: false };
}
