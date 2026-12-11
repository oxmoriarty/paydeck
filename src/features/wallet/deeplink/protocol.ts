/**
 * Encrypted deeplink protocol shared by Phantom, Solflare and Backpack (connect, signMessage,
 * signTransaction, signAndSendTransaction). Pure functions: no browser globals, keys and URLs are parameters.
 *
 * Secret handling: the dapp secret key and the shared secret are only ever used for encryption and decryption.
 * They never appear in a built URL, an error value or a log line. Implemented per the official docs, untested on device.
 */
import bs58 from "bs58";
import nacl from "tweetnacl";
import type { WalletDeeplink } from "@/features/wallet/supported-wallets";
import { validateRedirectLink } from "./redirect";

const NONCE_LENGTH = nacl.box.nonceLength; // 24
const KEY_LENGTH = nacl.box.publicKeyLength; // 32
const ADDRESS_LENGTH = 32;
const MAX_PARAM_LENGTH = 32_768;
const MAX_ERROR_MESSAGE = 200;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type DeeplinkCluster = "mainnet-beta" | "devnet" | "testnet";

export interface DappKeypair {
  publicKey: string; // base58
  secretKey: string; // base58, keep in the flow store only
}

export function generateDappKeypair(): DappKeypair {
  const kp = nacl.box.keyPair();
  return { publicKey: bs58.encode(kp.publicKey), secretKey: bs58.encode(kp.secretKey) };
}

function decodeFixed(value: string, length: number): Uint8Array | null {
  try {
    const bytes = bs58.decode(value);
    return bytes.length === length ? bytes : null;
  } catch {
    return null;
  }
}

/** True for a base58 string that decodes to exactly 32 bytes (a Solana address or an x25519 public key). */
export function isBase58Key32(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && decodeFixed(value, ADDRESS_LENGTH) !== null;
}

/** Diffie-Hellman shared secret from the wallet encryption public key and the dapp secret key. Null on malformed keys. */
export function deriveSharedSecret(walletEncryptionPublicKey: string, dappSecretKey: string): Uint8Array | null {
  const pub = decodeFixed(walletEncryptionPublicKey, KEY_LENGTH);
  const sec = decodeFixed(dappSecretKey, nacl.box.secretKeyLength);
  if (!pub || !sec) return null;
  return nacl.box.before(pub, sec);
}

// ---------- Encryption ----------

export interface EncryptedPayload {
  nonce: string; // base58
  payload: string; // base58
}

export function encryptPayload(body: unknown, sharedSecret: Uint8Array, randomBytes: (n: number) => Uint8Array = nacl.randomBytes): EncryptedPayload {
  const nonce = randomBytes(NONCE_LENGTH);
  const box = nacl.box.after(encoder.encode(JSON.stringify(body)), nonce, sharedSecret);
  return { nonce: bs58.encode(nonce), payload: bs58.encode(box) };
}

export type DecryptError = "bad-nonce" | "bad-data" | "decrypt-failed" | "bad-json";
export type DecryptResult = { ok: true; value: unknown } | { ok: false; error: DecryptError };

/** Decrypts a wallet response. The error never carries key material or ciphertext. */
export function decryptResponse(data: string, nonce: string, sharedSecret: Uint8Array): DecryptResult {
  const nonceBytes = decodeFixed(nonce, NONCE_LENGTH);
  if (!nonceBytes) return { ok: false, error: "bad-nonce" };
  let box: Uint8Array;
  try {
    box = bs58.decode(data);
  } catch {
    return { ok: false, error: "bad-data" };
  }
  if (box.length === 0) return { ok: false, error: "bad-data" };
  const opened = nacl.box.open.after(box, nonceBytes, sharedSecret);
  if (!opened) return { ok: false, error: "decrypt-failed" };
  try {
    return { ok: true, value: JSON.parse(decoder.decode(opened)) as unknown };
  } catch {
    return { ok: false, error: "bad-json" };
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Decrypted connect data: the user's Solana address and the opaque wallet session token. */
export function parseConnectData(value: unknown): { publicKey: string; session: string } | null {
  if (!isRecord(value)) return null;
  const { public_key, session } = value;
  if (!isBase58Key32(public_key)) return null;
  if (typeof session !== "string" || session.length === 0 || session.length > 4096) return null;
  return { publicKey: public_key, session };
}

/** Decrypted signMessage data: base58 64 byte detached signature. */
export function parseSignMessageData(value: unknown): { signature: string } | null {
  if (!isRecord(value) || typeof value.signature !== "string") return null;
  return decodeFixed(value.signature, nacl.sign.signatureLength) ? { signature: value.signature } : null;
}

/** Decrypted signTransaction data: base58 signed serialized transaction. */
export function parseSignTransactionData(value: unknown): { transaction: string } | null {
  if (!isRecord(value) || typeof value.transaction !== "string" || value.transaction.length === 0) return null;
  try {
    bs58.decode(value.transaction);
  } catch {
    return null;
  }
  return { transaction: value.transaction };
}

/** Decrypted signAndSendTransaction data: base58 transaction signature (64 bytes). */
export function parseSignAndSendData(value: unknown): { signature: string } | null {
  return parseSignMessageData(value);
}

// ---------- URL builders ----------

interface BaseParams {
  wallet: WalletDeeplink;
  dappPublicKey: string;
  redirectLink: string;
  /** Page origin, used to validate redirectLink and as app_url. */
  pageOrigin: string;
  nodeEnv?: string;
}

function checkedRedirect(p: BaseParams): URL {
  if (!isBase58Key32(p.dappPublicKey)) throw new Error("Invalid dapp public key");
  const check = validateRedirectLink(p.redirectLink, p.pageOrigin, p.nodeEnv);
  if (!check.ok) throw new Error(check.reason);
  return check.url;
}

function toUrl(wallet: WalletDeeplink, method: string, params: Record<string, string>): string {
  const qs = new URLSearchParams(params).toString();
  return `${wallet.base}/${method}?${qs}`;
}

export function buildConnectUrl(p: BaseParams & { cluster?: DeeplinkCluster }): string {
  const redirect = checkedRedirect(p);
  return toUrl(p.wallet, "connect", {
    app_url: redirect.origin,
    dapp_encryption_public_key: p.dappPublicKey,
    redirect_link: p.redirectLink,
    cluster: p.cluster ?? "mainnet-beta",
  });
}

interface SignParams extends BaseParams {
  sharedSecret: Uint8Array;
  session: string;
  randomBytes?: (n: number) => Uint8Array;
}

function buildSignUrl(method: string, p: SignParams, body: Record<string, unknown>): string {
  checkedRedirect(p);
  if (!p.session) throw new Error("Missing wallet session");
  const { nonce, payload } = encryptPayload({ ...body, session: p.session }, p.sharedSecret, p.randomBytes);
  return toUrl(p.wallet, method, {
    dapp_encryption_public_key: p.dappPublicKey,
    nonce,
    redirect_link: p.redirectLink,
    payload,
  });
}

export function buildSignMessageUrl(p: SignParams & { message: Uint8Array; display?: "utf8" | "hex" }): string {
  return buildSignUrl("signMessage", p, { message: bs58.encode(p.message), display: p.display ?? "utf8" });
}

export function buildSignTransactionUrl(p: SignParams & { transaction: Uint8Array }): string {
  return buildSignUrl("signTransaction", p, { transaction: bs58.encode(p.transaction) });
}

/** Throws for wallets that do not support it (Phantom deprecates signAndSendTransaction). */
export function buildSignAndSendUrl(p: SignParams & { transaction: Uint8Array; sendOptions?: { skipPreflight?: boolean; preflightCommitment?: string; maxRetries?: number } }): string {
  if (!p.wallet.supportsSignAndSend) throw new Error("This wallet does not support signAndSendTransaction by deeplink");
  const body: Record<string, unknown> = { transaction: bs58.encode(p.transaction) };
  if (p.sendOptions) body.sendOptions = p.sendOptions;
  return buildSignUrl("signAndSendTransaction", p, body);
}

// ---------- Return parameter parsing ----------

export type ReturnParams =
  | { kind: "error"; flowId?: string; code: string; message: string }
  | { kind: "ok"; flowId?: string; walletEncryptionKey?: string; nonce: string; data: string };

const KEY_PARAMS = ["phantom_encryption_public_key", "solflare_encryption_public_key", "wallet_encryption_public_key"] as const;
const ALLOWED = new Set<string>(["pd_flow", "errorCode", "errorMessage", "nonce", "data", ...KEY_PARAMS]);

function sanitise(text: string, max: number): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export type ParseFailure = { kind: "invalid"; reason: string };

/**
 * Parses the query string a wallet appended to redirect_link. Rejects unknown params, duplicates, oversized
 * values and anything that is not a string. `expectedKeyParam` limits the accepted wallet key parameter to the
 * one the chosen wallet is documented to send.
 */
export function parseReturnParams(search: string | URLSearchParams, expectedKeyParam?: (typeof KEY_PARAMS)[number]): ReturnParams | ParseFailure {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const seen = new Map<string, string>();
  for (const [key, value] of params.entries()) {
    if (!ALLOWED.has(key)) return { kind: "invalid", reason: "Unexpected parameter" };
    if (seen.has(key)) return { kind: "invalid", reason: "Duplicate parameter" };
    if (typeof value !== "string" || value.length > MAX_PARAM_LENGTH) return { kind: "invalid", reason: "Invalid parameter value" };
    seen.set(key, value);
  }

  const flowId = seen.get("pd_flow");
  const base = flowId !== undefined ? { flowId } : {};

  if (seen.has("errorCode") || seen.has("errorMessage")) {
    return {
      kind: "error",
      ...base,
      code: sanitise(seen.get("errorCode") ?? "unknown", 32),
      message: sanitise(seen.get("errorMessage") ?? "The wallet reported an error", MAX_ERROR_MESSAGE),
    };
  }

  const nonce = seen.get("nonce");
  const data = seen.get("data");
  if (!nonce || !data) return { kind: "invalid", reason: "Missing response data" };

  const keyParams = KEY_PARAMS.filter((k) => seen.has(k));
  if (keyParams.length > 1) return { kind: "invalid", reason: "Multiple wallet keys" };
  let walletEncryptionKey: string | undefined;
  if (keyParams.length === 1) {
    const name = keyParams[0];
    if (expectedKeyParam && name !== expectedKeyParam) return { kind: "invalid", reason: "Unexpected wallet key parameter" };
    const value = seen.get(name)!;
    if (!decodeFixed(value, KEY_LENGTH)) return { kind: "invalid", reason: "Invalid wallet encryption key" };
    walletEncryptionKey = value;
  }

  return { kind: "ok", ...base, ...(walletEncryptionKey ? { walletEncryptionKey } : {}), nonce, data };
}
