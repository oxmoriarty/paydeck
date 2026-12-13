import type { WalletKind } from "./config";

/**
 * Which signer an account uses. A guest invoice payer never has a Paydeck account, so a guest always uses an external
 * wallet. A signed in account follows the kind stored for its one wallet (external when it is not stored).
 */
export function signerKindFor(args: { guest: boolean; walletKind: WalletKind }): WalletKind {
  return args.guest ? "external" : args.walletKind;
}
