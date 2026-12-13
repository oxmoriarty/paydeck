import { errors, json } from "@/lib/api/respond";
import { embeddedWalletsConfig, walletKindAvailable, walletKindFor } from "@/server/embedded";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/**
 * Tells the signed in browser whether embedded wallets (Privy) are on and how this account's wallet is held.
 * With the Privy variables unset it answers { enabled: false } and the browser never loads Privy. Only the public
 * app id is returned, never the secret.
 */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const cfg = embeddedWalletsConfig();
  if (!cfg.enabled) return json({ enabled: false });
  const [available, kind] = await Promise.all([walletKindAvailable(), walletKindFor(user.id)]);
  // Without the migration nothing can be stored as embedded, so the feature stays hidden and inert.
  if (!available) return json({ enabled: false });
  return json({ enabled: true, appId: cfg.appId, solanaRpcUrl: cfg.solanaRpcUrl, kind });
}
