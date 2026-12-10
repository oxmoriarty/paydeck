import { errors, json } from "@/lib/api/respond";
import { recoveryIdSchema } from "@/lib/validation/schemas";
import { completeRecovery } from "@/server/services/wallet-change";
import { walletChangeDeps } from "@/server/wallet-change";
import { guardWalletChange } from "@/server/wallet-change/guard";

/** The owner asks to complete a request. SQL rejects it before 48 hours and while a merchant review is open. */
export async function POST(request: Request) {
  const g = await guardWalletChange(request, { fresh: false });
  if (g instanceof Response) return g;
  const parsed = recoveryIdSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const r = await completeRecovery(walletChangeDeps(), { requestId: parsed.data.requestId, actorUserId: g.user.id, ipHash: g.ipHash });
  if (r.ok) return json({ ok: true, notification: r.notification });
  if (r.reason === "not_found") return errors.forbidden();
  return json({ error: r.reason, message: "The recovery cannot be completed yet." }, 409);
}
