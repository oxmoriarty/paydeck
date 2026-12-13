/**
 * Pure return handling for the wallet deeplink flow. No React, no browser globals: the flow store, the page
 * origin and the HTTP poster are parameters, so every transition is unit tested.
 *
 * Order of operations on the return page (enforced by the hook): strip the URL, then call processReturn
 * (synchronous, single use take of the flow), then the async helpers. Nothing here logs. Secrets (dapp secret
 * key, shared secret, session) never leave this module except inside the flow store.
 *
 * Implemented per the wallet docs, untested on a real device.
 */
import bs58 from "bs58";
import nacl from "tweetnacl";
import { SUPPORTED_WALLETS, type SupportedWallet } from "@/features/wallet/supported-wallets";
import { canonicalOffchainBytes } from "@/lib/solana/siws";
import {
  buildSignMessageUrl,
  decryptResponse,
  deriveSharedSecret,
  parseConnectData,
  parseReturnParams,
  parseSignAndSendData,
  parseSignMessageData,
  parseSignTransactionData,
} from "./protocol";
import { buildRedirectLink, isSafeRelativePath, isValidFlowId } from "./redirect";
import type { FlowPurpose, FlowRecord, FlowStore, StorageLike } from "./flow-store";
import { FLOW_TTL_MS } from "./flow-store";

/** Purpose names the existing /api/wallet/challenge endpoint already accepts. */
export const SERVER_PURPOSE: Partial<Record<FlowPurpose, "login" | "signup" | "wallet-replace-old" | "wallet-replace-new" | "wallet-recovery">> = {
  login: "login",
  link: "signup",
  "replace-old": "wallet-replace-old",
  "replace-new": "wallet-replace-new",
  recover: "wallet-recovery",
};

export const MESSAGES = {
  expired: "This wallet link expired. Start again.",
  cancelled: "You cancelled in your wallet.",
  walletError: "The wallet could not complete the request. Try again.",
  invalid: "The wallet response could not be verified. Start again.",
  mismatch: "The wallet that signed is not the wallet that connected. Start again.",
  generic: "Wallet sign in failed. Start again.",
  networkFailed: "The connection dropped while checking the wallet response. Check your connection and start again.",
  pollFailed: "Payment submitted. We could not check the result because the connection dropped. Open the payment page to see the status.",
} as const;

export type ReturnOutcome =
  | { kind: "none" }
  | { kind: "expired" }
  | { kind: "invalid" }
  | { kind: "cancelled"; returnPath: string }
  | { kind: "wallet-error"; returnPath: string }
  | { kind: "connected"; flow: FlowRecord; address: string; session: string; walletEncryptionKey: string }
  | { kind: "signed"; flow: FlowRecord; signature: string }
  /** Pay: the wallet returned the signed transaction (base58). It is converted and posted by payment-flows. */
  | { kind: "signed-transaction"; flow: FlowRecord; transaction: string }
  /** Refund: the wallet signed and sent; this is the transaction signature (base58). The server verifies it. */
  | { kind: "sent"; flow: FlowRecord; signature: string };

function walletFor(flow: FlowRecord): SupportedWallet | null {
  const w = SUPPORTED_WALLETS.find((s) => s.id === flow.walletId);
  return w?.deeplink ? w : null;
}

/**
 * Consumes the flow named by `pd_flow` (single use) and decrypts the wallet response. Synchronous so the caller
 * can strip the URL and take the flow before any await.
 */
export function processReturn(input: { search: string; origin: string; store: FlowStore }): ReturnOutcome {
  const { search, origin, store } = input;
  const first = parseReturnParams(search);
  if (first.kind === "invalid") return search === "" ? { kind: "none" } : { kind: "invalid" };
  if (!isValidFlowId(first.flowId)) return search === "" ? { kind: "none" } : { kind: "invalid" };

  const flow = store.take(first.flowId);
  if (!flow) return { kind: "expired" };
  if (flow.origin !== origin) return { kind: "invalid" };
  const wallet = walletFor(flow);
  if (!wallet?.deeplink) return { kind: "invalid" };

  if (first.kind === "error") {
    return first.code === "4001" ? { kind: "cancelled", returnPath: flow.returnPath } : { kind: "wallet-error", returnPath: flow.returnPath };
  }

  const parsed = parseReturnParams(search, wallet.deeplink.walletKeyParam);
  if (parsed.kind !== "ok") return { kind: "invalid" };

  if (flow.step === "connect") {
    if (!parsed.walletEncryptionKey) return { kind: "invalid" };
    const shared = deriveSharedSecret(parsed.walletEncryptionKey, flow.dappSecretKey);
    if (!shared) return { kind: "invalid" };
    const decrypted = decryptResponse(parsed.data, parsed.nonce, shared);
    if (!decrypted.ok) return { kind: "invalid" };
    const connect = parseConnectData(decrypted.value);
    if (!connect) return { kind: "invalid" };
    return { kind: "connected", flow, address: connect.publicKey, session: connect.session, walletEncryptionKey: parsed.walletEncryptionKey };
  }

  if (flow.step === "sign-message") {
    // The wallet encryption key came with connect; a different key on this step is not accepted.
    if (parsed.walletEncryptionKey || !flow.walletEncryptionKey) return { kind: "invalid" };
    const shared = deriveSharedSecret(flow.walletEncryptionKey, flow.dappSecretKey);
    if (!shared) return { kind: "invalid" };
    const decrypted = decryptResponse(parsed.data, parsed.nonce, shared);
    if (!decrypted.ok) return { kind: "invalid" };
    const signed = parseSignMessageData(decrypted.value);
    if (!signed) return { kind: "invalid" };
    // The binding is the signature check below against the address the challenge was issued for, plus the server.
    if (!flow.expectedAddress) return { kind: "invalid" };
    // Local sanity check only. The server verifies the signature again.
    const message = flow.context.message;
    if (typeof message !== "string") return { kind: "invalid" };
    const sig = bs58.decode(signed.signature);
    const key = bs58.decode(flow.expectedAddress);
    const wrapped = canonicalOffchainBytes(message, flow.expectedAddress);
    const ok = nacl.sign.detached.verify(new TextEncoder().encode(message), sig, key) || (!!wrapped && nacl.sign.detached.verify(wrapped, sig, key));
    if (!ok) return { kind: "invalid" };
    return { kind: "signed", flow, signature: signed.signature };
  }

  if ((flow.step === "sign-transaction" && flow.purpose === "pay") || (flow.step === "sign-send" && flow.purpose === "refund")) {
    if (parsed.walletEncryptionKey || !flow.walletEncryptionKey) return { kind: "invalid" };
    // The payer or refund signer was checked against the server in payment-flows (preparePayment, assertRefundSigner).
    if (!flow.expectedAddress) return { kind: "invalid" };
    const shared = deriveSharedSecret(flow.walletEncryptionKey, flow.dappSecretKey);
    if (!shared) return { kind: "invalid" };
    const decrypted = decryptResponse(parsed.data, parsed.nonce, shared);
    if (!decrypted.ok) return { kind: "invalid" };
    if (flow.step === "sign-transaction") {
      const tx = parseSignTransactionData(decrypted.value);
      return tx ? { kind: "signed-transaction", flow, transaction: tx.transaction } : { kind: "invalid" };
    }
    const sent = parseSignAndSendData(decrypted.value);
    return sent ? { kind: "sent", flow, signature: sent.signature } : { kind: "invalid" };
  }

  return { kind: "invalid" };
}

export type PostJson = (path: string, body: unknown) => Promise<{ ok: boolean; data: Record<string, string> }>;

export type PrepareResult = { kind: "ready"; url: string; walletName: string } | { kind: "error"; message: string };

/**
 * After connect: ask the server for the SIWS challenge for the connected address (existing endpoint, unchanged),
 * keep it in the rotated flow record, and build the signMessage deeplink. The caller must navigate only from a
 * user tap, because Android does not reliably open app links from a non-gesture navigation.
 */
export async function prepareSign(input: {
  outcome: Extract<ReturnOutcome, { kind: "connected" }>;
  store: FlowStore;
  post: PostJson;
  origin: string;
  nodeEnv?: string;
}): Promise<PrepareResult> {
  const { outcome, store, post, origin } = input;
  const { flow } = outcome;
  const wallet = walletFor(flow);
  const serverPurpose = SERVER_PURPOSE[flow.purpose];
  if (!wallet?.deeplink || !serverPurpose) return { kind: "error", message: MESSAGES.generic };

  const challenge = await post("/api/wallet/challenge", { walletAddress: outcome.address, purpose: serverPurpose });
  if (!challenge.ok) return { kind: "error", message: challenge.data.message ?? MESSAGES.generic };
  const { challengeId, nonce, message } = challenge.data;
  if (!challengeId || !nonce || !message) return { kind: "error", message: MESSAGES.generic };

  const next = store.rotateStep(
    { ...flow, expectedAddress: outcome.address },
    {
      step: "sign-message",
      walletEncryptionKey: outcome.walletEncryptionKey,
      walletPublicKey: outcome.address,
      session: outcome.session,
      context: { ...flow.context, challengeId, nonce, message },
    },
  );
  // rotateStep spreads the previous record, so expectedAddress is carried over.
  try {
    const shared = deriveSharedSecret(outcome.walletEncryptionKey, next.dappSecretKey);
    if (!shared) {
      store.take(next.flowId);
      return { kind: "error", message: MESSAGES.invalid };
    }
    const url = buildSignMessageUrl({
      wallet: wallet.deeplink,
      dappPublicKey: next.dappPublicKey,
      redirectLink: buildRedirectLink(origin, next.flowId, input.nodeEnv),
      pageOrigin: origin,
      nodeEnv: input.nodeEnv,
      sharedSecret: shared,
      session: outcome.session,
      message: new TextEncoder().encode(message),
      display: "utf8",
    });
    return { kind: "ready", url, walletName: wallet.displayName };
  } catch {
    store.take(next.flowId);
    return { kind: "error", message: MESSAGES.generic };
  }
}

// ---------- Replace wallet: first signature held between the two flows ----------

export interface Proof {
  challengeId: string;
  nonce: string;
  signature: string;
}

const STASH_KEY = "pd_replace_old_proof";

/**
 * Holds the signature from the CURRENT wallet while the user connects the NEW wallet (a second flow, possibly in
 * a different wallet app). It is a signature over a single use server challenge, not a key. It expires with the
 * flow TTL, is consumed on use, and lives in localStorage for the same reason as the flow store (Android may open
 * the return in another tab). The server still checks both proofs, the 15 minute fresh login rule and its own
 * challenge expiry.
 */
export function createProofStash(storage: StorageLike, now: () => number = Date.now) {
  return {
    /** `ownerId` is the signed in user the proof was collected for. */
    put(proof: Proof, ownerId?: string): void {
      storage.setItem(STASH_KEY, JSON.stringify({ proof, expiresAt: now() + FLOW_TTL_MS, ...(ownerId ? { ownerId } : {}) }));
    },
    /**
     * When `ownerId` is given, a stash that belongs to a different user (or to nobody) is discarded and
     * reads as empty, so a proof collected under one account is never offered to another.
     */
    peek(ownerId?: string): Proof | null {
      const raw = storage.getItem(STASH_KEY);
      if (!raw) return null;
      try {
        const v = JSON.parse(raw) as { proof?: Proof; expiresAt?: number; ownerId?: unknown };
        if (ownerId !== undefined && v.ownerId !== ownerId) {
          storage.removeItem(STASH_KEY);
          return null;
        }
        if (!v.proof || typeof v.expiresAt !== "number" || now() >= v.expiresAt) {
          storage.removeItem(STASH_KEY);
          return null;
        }
        const { challengeId, nonce, signature } = v.proof;
        if (typeof challengeId !== "string" || typeof nonce !== "string" || typeof signature !== "string") {
          storage.removeItem(STASH_KEY);
          return null;
        }
        return { challengeId, nonce, signature };
      } catch {
        storage.removeItem(STASH_KEY);
        return null;
      }
    },
    take(ownerId?: string): Proof | null {
      const p = this.peek(ownerId);
      storage.removeItem(STASH_KEY);
      return p;
    },
    clear(): void {
      storage.removeItem(STASH_KEY);
    },
    /** Removes the stash when it has expired or is malformed. */
    purgeExpired(): void {
      this.peek();
    },
  };
}
export type ProofStash = ReturnType<typeof createProofStash>;

export type CompleteResult =
  | { kind: "done"; returnPath: string; notice?: string }
  | { kind: "error"; message: string; returnPath: string };

/** The signed in user the flow was started for (set by the replace wallet screen). */
function ownerOf(context: Record<string, unknown>): string | undefined {
  return typeof context.ownerId === "string" && context.ownerId.length > 0 ? context.ownerId : undefined;
}

/** After sign: call the same endpoint, with the same body, as the Wallet Standard path. */
export async function completeSign(input: {
  outcome: Extract<ReturnOutcome, { kind: "signed" }>;
  post: PostJson;
  stash: ProofStash;
}): Promise<CompleteResult> {
  const { flow, signature } = input.outcome;
  const { post, stash } = input;
  const returnPath = isSafeRelativePath(flow.returnPath) ? flow.returnPath : "/app";
  const address = flow.expectedAddress;
  const { challengeId, nonce } = flow.context as { challengeId?: unknown; nonce?: unknown };
  const fail = (message: string): CompleteResult => ({ kind: "error", message, returnPath });
  if (!address || typeof challengeId !== "string" || typeof nonce !== "string") return fail(MESSAGES.generic);
  const proof: Proof = { challengeId, nonce, signature };
  const walletName = SUPPORTED_WALLETS.find((s) => s.id === flow.walletId)?.standardNames[0];

  switch (flow.purpose) {
    case "login": {
      const r = await post("/api/wallet/verify", { walletAddress: address, ...proof });
      return r.ok ? { kind: "done", returnPath } : fail("This wallet is not linked to an account, or verification failed.");
    }
    case "link": {
      const r = await post("/api/wallet/verify", { walletAddress: address, ...proof, ...(walletName ? { walletName } : {}) });
      return r.ok ? { kind: "done", returnPath } : fail(r.data.message ?? "Wallet verification failed.");
    }
    case "replace-old":
      stash.put(proof, ownerOf(flow.context));
      return { kind: "done", returnPath, notice: "Step 1 of 2 done. Now connect the NEW wallet." };
    case "replace-new": {
      const old = stash.take(ownerOf(flow.context));
      if (!old) return fail("The first signature expired. Start the replacement again.");
      const r = await post("/api/wallet/replace", { newWalletAddress: address, old, new: proof, ...(walletName ? { walletName } : {}) });
      return r.ok ? { kind: "done", returnPath, notice: "Your wallet was replaced." } : fail(r.data.message ?? "Wallet verification failed.");
    }
    case "recover": {
      const r = await post("/api/wallet/recovery/request", { newWalletAddress: address, proof });
      return r.ok ? { kind: "done", returnPath, notice: r.data.message } : fail(r.data.message ?? "Recovery request failed.");
    }
    default:
      return fail(MESSAGES.generic);
  }
}
