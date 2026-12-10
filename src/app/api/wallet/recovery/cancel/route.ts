import { errors, json } from "@/lib/api/respond";
import { recoveryIdSchema } from "@/lib/validation/schemas";
import { supabaseRpc } from "@/server/payments";
import { cancelRecovery } from "@/server/services/wallet-change";
import { guardWalletChange } from "@/server/wallet-change/guard";

/** Cancels the signed in user's own pending request. Allowed at any time during the cooldown. */
export async function POST(request: Request) {
  const g = await guardWalletChange(request, { fresh: false });
  if (g instanceof Response) return g;
  const parsed = recoveryIdSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const ok = await cancelRecovery(supabaseRpc, { userId: g.user.id, requestId: parsed.data.requestId, ipHash: g.ipHash });
  return ok ? json({ ok: true }) : json({ error: "not_pending", message: "There is no pending request to cancel." }, 409);
}
