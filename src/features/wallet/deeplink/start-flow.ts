/**
 * Starts a deeplink flow and returns the connect URL. The caller navigates inside a click handler
 * (window.location.assign), because Android does not reliably open app links from non-gesture navigation.
 */
import { findSupportedWallet, SUPPORTED_WALLETS } from "@/features/wallet/supported-wallets";
import { deeplinkClusterFor, publicNetwork } from "@/lib/solana/network";
import { buildConnectUrl } from "./protocol";
import { buildRedirectLink } from "./redirect";
import { createFlowStore, type FlowPurpose, type FlowStore, type StorageLike } from "./flow-store";
import { createProofStash, type ProofStash } from "./return-handler";

/** Browser singletons over localStorage. Null when storage is unavailable (private mode, blocked). */
export function browserStorage(): StorageLike | null {
  try {
    const s = window.localStorage;
    const probe = "pd_probe";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function browserFlowStore(): FlowStore | null {
  const s = browserStorage();
  return s ? createFlowStore({ storage: s }) : null;
}

export function browserProofStash(): ProofStash | null {
  const s = browserStorage();
  return s ? createProofStash(s) : null;
}

export interface StartFlowInput {
  store: FlowStore;
  walletId: string;
  purpose: FlowPurpose;
  /** Relative path to open when the flow finishes. */
  returnPath: string;
  origin: string;
  nodeEnv?: string;
  /** Small JSON kept in the flow record (pay: order inputs, refund: payment reference). Never secrets. */
  context?: Record<string, unknown>;
}

/** Creates the flow record and builds the connect URL. Throws for wallets without a documented deeplink or an invalid origin. */
export function startDeeplinkFlow(input: StartFlowInput): string {
  const wallet = SUPPORTED_WALLETS.find((w) => w.id === input.walletId);
  if (!wallet?.deeplink || !findSupportedWallet(wallet.standardNames[0])) throw new Error("This wallet has no deeplink flow");
  input.store.purgeExpired();
  const flow = input.store.create({
    walletId: wallet.id,
    purpose: input.purpose,
    step: "connect",
    origin: input.origin,
    returnPath: input.returnPath,
    ...(input.context ? { context: input.context } : {}),
  });
  try {
    return buildConnectUrl({
      wallet: wallet.deeplink,
      dappPublicKey: flow.dappPublicKey,
      redirectLink: buildRedirectLink(input.origin, flow.flowId, input.nodeEnv),
      cluster: deeplinkClusterFor(publicNetwork()),
      pageOrigin: input.origin,
      nodeEnv: input.nodeEnv,
    });
  } catch (e) {
    input.store.take(flow.flowId);
    throw e;
  }
}
