/**
 * Single use, time limited store for in-flight wallet deeplink flows.
 *
 * Storage choice: the browser instance is `localStorage`, not `sessionStorage`. Android can open the wallet
 * redirect in a new tab (or a different browser tab than the one that started the flow), and sessionStorage is
 * per tab, so the flow record would be lost. The trade-off is that the record is readable by any script on this
 * origin for up to 10 minutes, which is why take() deletes it on first read, expiry is short, the CSP is strict,
 * and the secret key is never put in a URL, a log, or sent to the server.
 *
 * The dapp secret key only lives here for the duration of the flow. Callers must not copy it elsewhere.
 */
import bs58 from "bs58";
import nacl from "tweetnacl";
import { generateDappKeypair } from "./protocol";
import { isSafeRelativePath } from "./redirect";

export type FlowPurpose = "login" | "link" | "replace-old" | "replace-new" | "recover" | "pay" | "refund";
export type FlowStep = "connect" | "sign-message" | "sign-transaction" | "sign-send";

export const FLOW_TTL_MS = 10 * 60 * 1000;
const KEY_PREFIX = "pd_deeplink_flow:";
const MAX_CONTEXT_BYTES = 4096;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

export interface FlowRecord {
  flowId: string;
  walletId: string;
  purpose: FlowPurpose;
  step: FlowStep;
  dappSecretKey: string;
  dappPublicKey: string;
  /** Wallet x25519 key from the connect response; used for the shared secret on later steps. */
  walletEncryptionKey?: string;
  /** The user's Solana address returned by connect. */
  walletPublicKey?: string;
  session?: string;
  expectedAddress?: string;
  /** Small JSON: challengeId, nonce, message, orderId, ... Never secrets. */
  context: Record<string, unknown>;
  /** Fixed internal path to go to when the flow finishes. */
  returnPath: string;
  origin: string;
  createdAt: number;
  expiresAt: number;
}

export interface CreateFlowInput {
  walletId: string;
  purpose: FlowPurpose;
  step: FlowStep;
  origin: string;
  returnPath: string;
  expectedAddress?: string;
  context?: Record<string, unknown>;
}

export type RotateInput = Partial<Pick<FlowRecord, "walletEncryptionKey" | "walletPublicKey" | "session" | "context">> & { step: FlowStep };

const PURPOSES: readonly string[] = ["login", "link", "replace-old", "replace-new", "recover", "pay", "refund"];
const STEPS: readonly string[] = ["connect", "sign-message", "sign-transaction", "sign-send"];

function isRecordShape(v: unknown): v is FlowRecord {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.flowId === "string" &&
    typeof r.walletId === "string" &&
    typeof r.purpose === "string" && PURPOSES.includes(r.purpose) &&
    typeof r.step === "string" && STEPS.includes(r.step) &&
    typeof r.dappSecretKey === "string" &&
    typeof r.dappPublicKey === "string" &&
    typeof r.returnPath === "string" && isSafeRelativePath(r.returnPath) &&
    typeof r.origin === "string" &&
    typeof r.createdAt === "number" &&
    typeof r.expiresAt === "number" &&
    typeof r.context === "object" && r.context !== null
  );
}

function assertContext(context: unknown): Record<string, unknown> {
  const ctx = (context ?? {}) as Record<string, unknown>;
  if (typeof ctx !== "object" || Array.isArray(ctx)) throw new Error("Flow context must be an object");
  if (JSON.stringify(ctx).length > MAX_CONTEXT_BYTES) throw new Error("Flow context is too large");
  return ctx;
}

export interface FlowStoreOptions {
  storage: StorageLike;
  now?: () => number;
  ttlMs?: number;
  randomBytes?: (n: number) => Uint8Array;
}

export function createFlowStore(options: FlowStoreOptions) {
  const { storage } = options;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? FLOW_TTL_MS;
  const randomBytes = options.randomBytes ?? nacl.randomBytes;

  const newFlowId = () => bs58.encode(randomBytes(16));
  const keyFor = (id: string) => `${KEY_PREFIX}${id}`;

  function write(record: FlowRecord): void {
    storage.setItem(keyFor(record.flowId), JSON.stringify(record));
  }

  return {
    /** Starts a flow with a fresh dapp keypair. */
    create(input: CreateFlowInput): FlowRecord {
      if (!isSafeRelativePath(input.returnPath)) throw new Error("Unsafe return path");
      const kp = generateDappKeypair();
      const t = now();
      const record: FlowRecord = {
        flowId: newFlowId(),
        walletId: input.walletId,
        purpose: input.purpose,
        step: input.step,
        dappSecretKey: kp.secretKey,
        dappPublicKey: kp.publicKey,
        ...(input.expectedAddress ? { expectedAddress: input.expectedAddress } : {}),
        context: assertContext(input.context),
        returnPath: input.returnPath,
        origin: input.origin,
        createdAt: t,
        expiresAt: t + ttlMs,
      };
      write(record);
      return record;
    },

    /**
     * Reads and deletes the record before returning it. A replayed URL finds nothing. Returns null for unknown,
     * malformed or expired ids (expired records are still deleted).
     */
    take(flowId: string): FlowRecord | null {
      const key = keyFor(flowId);
      const raw = storage.getItem(key);
      if (raw === null) return null;
      storage.removeItem(key);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null;
      }
      if (!isRecordShape(parsed) || parsed.flowId !== flowId) return null;
      if (now() >= parsed.expiresAt) return null;
      return parsed;
    },

    /**
     * Moves a taken record to its next step under a NEW flow id, keeping the same keypair (wallets bind the
     * shared secret to the dapp public key) and refreshing the expiry. The caller passes the record returned by take().
     */
    rotateStep(previous: FlowRecord, next: RotateInput): FlowRecord {
      storage.removeItem(keyFor(previous.flowId));
      const t = now();
      const record: FlowRecord = {
        ...previous,
        ...(next.walletEncryptionKey ? { walletEncryptionKey: next.walletEncryptionKey } : {}),
        ...(next.walletPublicKey ? { walletPublicKey: next.walletPublicKey } : {}),
        ...(next.session ? { session: next.session } : {}),
        step: next.step,
        context: next.context ? assertContext(next.context) : previous.context,
        flowId: newFlowId(),
        createdAt: t,
        expiresAt: t + ttlMs,
      };
      write(record);
      return record;
    },

    /** Deletes expired and malformed records. */
    purgeExpired(): number {
      const t = now();
      const stale: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || !key.startsWith(KEY_PREFIX)) continue;
        const raw = storage.getItem(key);
        let expired = true;
        try {
          const parsed: unknown = raw ? JSON.parse(raw) : null;
          expired = !isRecordShape(parsed) || t >= parsed.expiresAt;
        } catch {
          expired = true;
        }
        if (expired) stale.push(key);
      }
      for (const key of stale) storage.removeItem(key);
      return stale.length;
    },

    /** True when an unexpired flow record exists (the user started a flow and has not come back yet). Does not consume it. */
    hasActive(): boolean {
      const t = now();
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || !key.startsWith(KEY_PREFIX)) continue;
        try {
          const parsed: unknown = JSON.parse(storage.getItem(key) ?? "null");
          if (isRecordShape(parsed) && t < parsed.expiresAt) return true;
        } catch {
          // ignore malformed records
        }
      }
      return false;
    },

    /** Deletes every flow record (on sign out, cancel, or after a finished flow). */
    clearAll(): void {
      const all: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && key.startsWith(KEY_PREFIX)) all.push(key);
      }
      for (const key of all) storage.removeItem(key);
    },
  };
}

export type FlowStore = ReturnType<typeof createFlowStore>;
