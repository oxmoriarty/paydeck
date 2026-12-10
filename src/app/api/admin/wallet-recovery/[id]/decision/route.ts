import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { recoveryDecisionSchema } from "@/lib/validation/schemas";
import { supabaseRpc } from "@/server/payments";
import { adminUser } from "@/server/admin";
import { reviewRecovery } from "@/server/services/wallet-change";
import { z } from "zod";

/** Records an admin approval or rejection with an explanation and evidence. It never moves a wallet. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const admin = await adminUser();
  if (!admin) return json({ error: "not_found", message: "Not found." }, 404);
  if (!sameOrigin(request, serverEnv().NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const input = recoveryDecisionSchema.safeParse(await request.json().catch(() => null));
  if (!id.success || !input.success) return errors.badRequest();
  const r = await reviewRecovery(supabaseRpc, { adminId: admin.id, requestId: id.data, ...input.data });
  if (!r.ok) return json({ error: r.reason, message: "This request cannot be reviewed." }, 409);
  return json({ ok: true, decision: r.decision });
}
