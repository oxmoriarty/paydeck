import { errors, json } from "@/lib/api/respond";
import { walletKindFor } from "@/server/embedded";
import { passkeyAvailability } from "@/server/passkey";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/** Whether the Paydeck passkey check can be used and whether it is on, for the Settings panel. Embedded wallets only. */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  if ((await walletKindFor(user.id)) !== "embedded") return json({ available: false });
  try {
    const a = await passkeyAvailability(user.id);
    if (!a.available) return json({ available: false });
    return json({ available: true, enabled: a.state.enabled, credentials: a.state.credentials });
  } catch {
    return json({ available: false });
  }
}
