import { errors, json } from "@/lib/api/respond";
import { passkeyAvailability } from "@/server/passkey";
import { embeddedWalletsConfig, walletKindAvailable, walletKindFor } from "@/server/embedded";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/**
 * Tells the signed in browser whether embedded wallets (Openfort) are on and how this account's wallet is held.
 * With the Openfort variables unset, or the migration not applied, it answers { enabled: false } and the browser never
 * loads Openfort. Only public values are returned (publishable keys, cluster, the public browser RPC URL). The browser RPC
 * URL is never the server SOLANA_RPC_URL.
 */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const cfg = embeddedWalletsConfig();
  if (!cfg.enabled) return json({ enabled: false });
  const [available, kind] = await Promise.all([walletKindAvailable(), walletKindFor(user.id)]);
  if (!available) return json({ enabled: false });
  // Whether the Paydeck passkey check is on for this account, so the browser asks for it before signing. Never true for an
  // external wallet. A read problem is reported as unknown (null): the browser then does not guess, and the server decides.
  let passkeyCheck: boolean | null = false;
  if (kind === "embedded") {
    try {
      const a = await passkeyAvailability(user.id);
      passkeyCheck = a.available && a.state.enabled;
    } catch {
      passkeyCheck = null;
    }
  }
  return json({
    passkeyCheck,
    enabled: true,
    publishableKey: cfg.publishableKey,
    shieldPublishableKey: cfg.shieldPublishableKey,
    cluster: cfg.cluster,
    browserRpcUrl: cfg.browserRpcUrl,
    kind,
  });
}
