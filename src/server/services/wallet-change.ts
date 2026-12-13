import type { DbRpc } from "@/lib/payments/store";
import { logError } from "@/lib/log";
import type { NotifyStatus } from "@/lib/notify/security-email";
import { buildSiwsMessage, decodeSignedMessage, unwrapOffchainMessage, verifySiwsSignature, type SiwsPurpose } from "@/lib/solana/siws";
import { verifyChallenge, type ChallengeRepo, type ChallengeRow, type SiwsConfig } from "@/server/services/wallet-challenge";

/**
 * Wallet replacement and lost wallet recovery. Signatures are verified here, on the server, over a message
 * rebuilt from the stored challenge. Addresses come from the database or from the signed challenge, never
 * from a client claim alone. The state changes happen in SQL functions that re-check the same bindings.
 */
export type Proof = { challengeId: string; nonce: string; signature: string; signedMessage?: string };

export type ChangeDeps = { repo: ChallengeRepo; config: SiwsConfig; rpc: DbRpc };

/** Marks a stored recovery proof as the off-chain wrapped bytes (base64) instead of the plain SIWS text. */
const OFFCHAIN_PREFIX = "offchain:";

type Verified = { row: ChallengeRow; message: string };

async function verifyProof(
  deps: ChangeDeps,
  a: { userId: string; address: string; purpose: SiwsPurpose; proof: Proof; now?: Date },
): Promise<Verified | null> {
  const row = await deps.repo.find(a.proof.challengeId);
  // Cross account and wrong purpose reuse is rejected before any signature work.
  if (!row || row.user_id !== a.userId || row.purpose !== a.purpose || row.wallet_address !== a.address) return null;
  const r = await verifyChallenge({
    repo: deps.repo,
    config: deps.config,
    address: a.address,
    challengeId: a.proof.challengeId,
    nonce: a.proof.nonce,
    signature: a.proof.signature,
    signedMessage: a.proof.signedMessage,
    now: a.now,
    deferConsumeFor: [a.purpose],
  });
  if (!r.ok) return null;
  const message = buildSiwsMessage({
    domain: row.domain,
    uri: deps.config.uri,
    address: row.wallet_address,
    purpose: row.purpose,
    nonce: a.proof.nonce,
    issuedAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
  });
  return { row: r.challenge, message };
}

const status = (r: unknown) => String((r as { status?: string } | null)?.status ?? "challenge_invalid");

// ---------------------------------------------------------------------------
// Normal replacement: current wallet signature plus new wallet signature.
// ---------------------------------------------------------------------------

export type ReplaceResult =
  | { ok: true }
  | { ok: false; reason: "old_signature_invalid" | "new_signature_invalid" | "wallet_unavailable" | "same_wallet" | "challenge_invalid" | "no_wallet" };

export async function replaceWalletTwoSignature(
  deps: ChangeDeps,
  a: {
    userId: string;
    /** Read from the database by the caller, never from the request. */
    currentAddress: string;
    newAddress: string;
    oldProof: Proof;
    newProof: Proof;
    walletName: string | null;
    ipHash: string;
    /**
     * Set when the kind of the account's wallet changes or stays embedded. Uses replace_wallet_with_kind, which sets
     * the kind in the same transaction as the swap. Left out for external to external, which uses replace_wallet.
     */
    newKind?: "external" | "embedded";
    now?: Date;
  },
): Promise<ReplaceResult> {
  if (a.currentAddress === a.newAddress) return { ok: false, reason: "same_wallet" };
  if (a.oldProof.challengeId === a.newProof.challengeId) return { ok: false, reason: "challenge_invalid" };
  const old = await verifyProof(deps, { userId: a.userId, address: a.currentAddress, purpose: "wallet-replace-old", proof: a.oldProof, now: a.now });
  if (!old) return { ok: false, reason: "old_signature_invalid" };
  const next = await verifyProof(deps, { userId: a.userId, address: a.newAddress, purpose: "wallet-replace-new", proof: a.newProof, now: a.now });
  if (!next) return { ok: false, reason: "new_signature_invalid" };
  const out = status(
    await deps.rpc(a.newKind ? "replace_wallet_with_kind" : "replace_wallet", {
      p_user_id: a.userId,
      p_old_challenge_id: old.row.id,
      p_old_nonce_hash: old.row.nonce_hash,
      p_new_challenge_id: next.row.id,
      p_new_nonce_hash: next.row.nonce_hash,
      p_new_address: a.newAddress,
      ...(a.newKind ? { p_new_kind: a.newKind } : {}),
      p_wallet_name: a.walletName,
      p_ip_hash: a.ipHash,
      ...(a.now ? { p_now: a.now.toISOString() } : {}),
    }),
  );
  if (out === "replaced") return { ok: true };
  if (out === "wallet_unavailable" || out === "same_wallet" || out === "no_wallet") return { ok: false, reason: out };
  return { ok: false, reason: "challenge_invalid" };
}

// ---------------------------------------------------------------------------
// Lost wallet recovery.
// ---------------------------------------------------------------------------

export type Notifier = (kind: "request" | "completion", info: { userId: string; newAddress: string; completesAt?: string; merchantReview?: boolean }) => Promise<NotifyStatus>;

export type RecoveryDeps = ChangeDeps & { notify: Notifier };

const iso = (d?: Date) => (d ? { p_now: d.toISOString() } : {});

async function notifyAndRecord(deps: RecoveryDeps, requestId: string, kind: "request" | "completion", info: Parameters<Notifier>[1]): Promise<NotifyStatus> {
  let result: NotifyStatus;
  try {
    result = await deps.notify(kind, info);
  } catch {
    result = "failed";
  }
  await deps.rpc("set_wallet_recovery_notification", { p_request_id: requestId, p_kind: kind, p_status: result });
  return result;
}

/** Called after the user entered the code Supabase Auth sent to the registered email. */
export async function recordEmailVerification(rpc: DbRpc, userId: string, now?: Date): Promise<void> {
  await rpc("record_recovery_email_check", { p_user_id: userId, ...iso(now) });
}

export type RequestRecoveryResult =
  | { ok: true; requestId: string; completesAt: string; merchantReviewRequired: boolean; notification: NotifyStatus }
  | { ok: false; reason: "proof_invalid" | "no_wallet" | "same_wallet" | "wallet_unavailable" | "already_pending" | "email_not_verified" | "challenge_invalid" };

export async function requestRecovery(
  deps: RecoveryDeps,
  a: { userId: string; newAddress: string; proof: Proof; ipHash: string; now?: Date },
): Promise<RequestRecoveryResult> {
  const v = await verifyProof(deps, { userId: a.userId, address: a.newAddress, purpose: "wallet-recovery", proof: a.proof, now: a.now });
  if (!v) return { ok: false, reason: "proof_invalid" };
  const r = (await deps.rpc("request_wallet_recovery", {
    p_user_id: a.userId,
    p_challenge_id: v.row.id,
    p_nonce_hash: v.row.nonce_hash,
    p_new_address: a.newAddress,
    // A wallet that signed the off-chain wrapped text is stored as the wrapped bytes so the completion check verifies the same bytes.
    p_proof_message: a.proof.signedMessage && a.proof.signedMessage !== Buffer.from(v.message).toString("base64") ? `${OFFCHAIN_PREFIX}${a.proof.signedMessage}` : v.message,
    p_proof_signature: a.proof.signature,
    p_ip_hash: a.ipHash,
    ...iso(a.now),
  })) as { status: string; request_id?: string; completes_at?: string; merchant_review_state?: string };
  if (r.status !== "requested" || !r.request_id || !r.completes_at) {
    return { ok: false, reason: (r.status as Extract<RequestRecoveryResult, { ok: false }>["reason"]) ?? "challenge_invalid" };
  }
  const merchantReviewRequired = r.merchant_review_state === "pending";
  const notification = await notifyAndRecord(deps, r.request_id, "request", {
    userId: a.userId,
    newAddress: a.newAddress,
    completesAt: r.completes_at,
    merchantReview: merchantReviewRequired,
  });
  return { ok: true, requestId: r.request_id, completesAt: r.completes_at, merchantReviewRequired, notification };
}

export async function cancelRecovery(rpc: DbRpc, a: { userId: string; requestId: string; ipHash: string; now?: Date }): Promise<boolean> {
  const r = await rpc("cancel_wallet_recovery", { p_user_id: a.userId, p_request_id: a.requestId, p_ip_hash: a.ipHash, ...iso(a.now) });
  return status(r) === "cancelled";
}

export type CompleteResult =
  | { ok: true; notification: NotifyStatus }
  | { ok: false; reason: "not_found" | "not_pending" | "cooldown_active" | "review_required" | "proof_invalid" | "wallet_changed" | "wallet_unavailable" };

/**
 * Completes a due request. `actorUserId` is set when a signed in user triggers it and must own the
 * request. The scheduled job leaves it unset. The stored ownership proof is verified again before the
 * SQL function re-checks the cooldown, merchant review and wallet state.
 */
export async function completeRecovery(
  deps: RecoveryDeps,
  a: { requestId: string; actorUserId?: string; ipHash: string; now?: Date },
): Promise<CompleteResult> {
  const req = (await deps.rpc("get_wallet_recovery_request", { p_request_id: a.requestId })) as
    | { user_id: string; new_address: string; proof_message: string; proof_signature: string }
    | null;
  if (!req || (a.actorUserId && req.user_id !== a.actorUserId)) return { ok: false, reason: "not_found" };
  const stored = req.proof_message.startsWith(OFFCHAIN_PREFIX);
  const signedAgain = stored
    ? (() => {
        // The wrapped bytes must still unwrap to the SIWS text the request was verified against, and carry the stored signature.
        const bytes = decodeSignedMessage(req.proof_message.slice(OFFCHAIN_PREFIX.length));
        const inner = bytes ? unwrapOffchainMessage(bytes) : null;
        return !!bytes && !!inner && verifySiwsSignature(inner.text, req.proof_signature, req.new_address, req.proof_message.slice(OFFCHAIN_PREFIX.length));
      })()
    : verifySiwsSignature(req.proof_message, req.proof_signature, req.new_address);
  if (!signedAgain) return { ok: false, reason: "proof_invalid" };
  const r = (await deps.rpc("complete_wallet_recovery", { p_request_id: a.requestId, p_ip_hash: a.ipHash, ...iso(a.now) })) as {
    status: string;
    user_id?: string;
    new_address?: string;
  };
  if (r.status !== "completed") return { ok: false, reason: r.status as Exclude<CompleteResult, { ok: true }>["reason"] };
  const notification = await notifyAndRecord(deps, a.requestId, "completion", { userId: req.user_id, newAddress: req.new_address });
  return { ok: true, notification };
}

export async function sweepDueRecoveries(deps: RecoveryDeps, a: { now?: Date; limit?: number }): Promise<{ completed: number; skipped: number; failed: number }> {
  const ids = ((await deps.rpc("due_wallet_recoveries", { p_limit: a.limit ?? 50, ...iso(a.now) })) as string[] | null) ?? [];
  let completed = 0;
  let failed = 0;
  for (const id of ids) {
    // A database or notification failure on one request must not stop the others. The failed request
    // stays as the transaction left it and is retried by the next sweep. Failures count as skipped and as failed,
    // so the route can report them with a 5xx status.
    try {
      const r = await completeRecovery(deps, { requestId: id, ipHash: "scheduled", now: a.now });
      if (r.ok) completed += 1;
    } catch {
      failed += 1;
      logError("wallet_recovery_complete_failed");
    }
  }
  return { completed, skipped: ids.length - completed, failed };
}

// ---------------------------------------------------------------------------
// Admin review of a merchant recovery.
// ---------------------------------------------------------------------------

export type ReviewResult = { ok: true; decision: "approved" | "rejected" } | { ok: false; reason: string };

export async function reviewRecovery(
  rpc: DbRpc,
  a: { adminId: string; requestId: string; decision: "approved" | "rejected"; explanation: string; evidenceRefs: string[]; now?: Date },
): Promise<ReviewResult> {
  const r = status(
    await rpc("review_wallet_recovery", {
      p_admin: a.adminId,
      p_request_id: a.requestId,
      p_decision: a.decision,
      p_explanation: a.explanation,
      p_evidence: a.evidenceRefs,
      ...iso(a.now),
    }),
  );
  return r === "approved" || r === "rejected" ? { ok: true, decision: r } : { ok: false, reason: r };
}
