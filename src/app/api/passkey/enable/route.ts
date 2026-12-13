import { errors, json } from "@/lib/api/respond";
import { assertionSchema } from "@/lib/passkey/schemas";
import { enablePasskeyCheck } from "@/lib/passkey/service";
import { logError } from "@/lib/log";
import { recordAudit } from "@/server/services/audit";
import { guardPasskey } from "@/server/passkey/guard";

/** Turns the check on after one successful assertion with the new passkey. */
export async function POST(request: Request) {
  const g = await guardPasskey(request);
  if (g instanceof Response) return g;
  const parsed = assertionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  try {
    const r = await enablePasskeyCheck(g.deps, { userId: g.userId, body: parsed.data });
    if (!r.ok) return json({ error: r.error, message: r.message }, r.status);
    await recordAudit({ type: "passkey_check_enabled", actorUserId: g.userId });
    return json({ ok: true });
  } catch {
    logError("passkey_enable_failed");
    return errors.server();
  }
}
