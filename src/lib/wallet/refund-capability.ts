/**
 * Refund signing capability detection and pre-sign authorization checks. Pure functions with no browser
 * or network access, so they are unit tested. Capability is read from the Wallet Standard features a
 * wallet advertises. Advertising a feature is not proof that the wallet works (see AUTH_WALLET.md matrix).
 *
 * Non-custodial rules enforced here: the merchant wallet signs each refund; there is no server key and
 * no RPC signing relay; a wallet that lacks the required method is reported, never replaced by another.
 */

export type RefundSigningMethod = "solana:signAndSendTransaction";

export type RefundCapability =
  | { status: "supported"; method: RefundSigningMethod }
  /** Can sign but not send. Paydeck has no client broadcast path and never relays through the server, so this is unsupported for refunds. */
  | { status: "sign_only"; method: null }
  | { status: "no_connect"; method: null }
  | { status: "unsupported"; method: null };

export type RefundUnsupportedStatus = Exclude<RefundCapability["status"], "supported">;

export interface FeatureBag {
  readonly features: Readonly<Record<string, unknown>>;
}

export function detectRefundCapability(wallet: FeatureBag): RefundCapability {
  const f = wallet.features;
  if (!("standard:connect" in f)) return { status: "no_connect", method: null };
  if ("solana:signAndSendTransaction" in f) return { status: "supported", method: "solana:signAndSendTransaction" };
  if ("solana:signTransaction" in f) return { status: "sign_only", method: null };
  return { status: "unsupported", method: null };
}

export class RefundWalletError extends Error {
  constructor(
    readonly code: "wallet_unsupported" | "wallet_sign_only" | "wallet_no_connect" | "wrong_signer" | "wallet_rejected" | "wallet_failed",
    message: string,
  ) {
    super(message);
    this.name = "RefundWalletError";
  }
}

/** Actionable message for a wallet that cannot send a refund. Never suggests a hidden fallback. */
export function unsupportedRefundMessage(walletName: string, status: RefundUnsupportedStatus): string {
  switch (status) {
    case "sign_only":
      return `${walletName} can sign transactions but does not offer send-and-sign (solana:signAndSendTransaction), which Paydeck needs for refunds. Nothing was sent. Use a wallet that supports it, such as the wallet that received the payment if it does, or update ${walletName}. Paydeck will not send a refund on your behalf.`;
    case "no_connect":
      return `${walletName} does not support the standard wallet connection, so Paydeck cannot use it for refunds. Nothing was sent. Choose another wallet.`;
    default:
      return `${walletName} does not support signing Solana transactions for web apps, so it cannot send a refund from Paydeck. Nothing was sent. Choose another wallet.`;
  }
}

/** Throws RefundWalletError with an actionable message unless the wallet can send a refund. */
export function assertRefundCapable(walletName: string, wallet: FeatureBag): RefundSigningMethod {
  const cap = detectRefundCapability(wallet);
  if (cap.status === "supported") return cap.method;
  const code = cap.status === "sign_only" ? "wallet_sign_only" : cap.status === "no_connect" ? "wallet_no_connect" : "wallet_unsupported";
  throw new RefundWalletError(code, unsupportedRefundMessage(walletName, cap.status));
}

const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

/** The connected account must be the merchant wallet the server bound to this refund. Nothing is signed otherwise. */
export function assertRefundSigner(connectedAddress: string, signerWallet: string): void {
  if (connectedAddress !== signerWallet) {
    throw new RefundWalletError("wrong_signer", `Connect the wallet that received this payment (${short(signerWallet)}) to refund it. Nothing was sent.`);
  }
}

/** Maps a wallet rejection or failure to a stable, non-leaky message. */
export function mapWalletError(e: unknown): RefundWalletError {
  if (e instanceof RefundWalletError) return e;
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  if (/reject|denied|declin|cancel|user closed/i.test(text)) {
    return new RefundWalletError("wallet_rejected", "You declined the refund in your wallet. Nothing was sent.");
  }
  return new RefundWalletError("wallet_failed", "Your wallet could not send the refund. Nothing was sent. Check the wallet, then try again.");
}
