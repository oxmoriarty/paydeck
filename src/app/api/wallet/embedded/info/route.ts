import { errors, json } from "@/lib/api/respond";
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
  return json({
    enabled: true,
    publishableKey: cfg.publishableKey,
    shieldPublishableKey: cfg.shieldPublishableKey,
    cluster: cfg.cluster,
    browserRpcUrl: cfg.browserRpcUrl,
    kind,
  });
}
