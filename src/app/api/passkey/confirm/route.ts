import { errors, json } from "@/lib/api/respond";
import { assertionSchema } from "@/lib/passkey/schemas";
import { confirmPasskeyNow } from "@/lib/passkey/service";
import { logError } from "@/lib/log";
import { guardPasskey } from "@/server/passkey/guard";

/** A fresh passkey confirmation with no side effect. The Export key screen asks for it right before it shows the key. */
export async function POST(request: Request) {
  const g = await guardPasskey(request);
  if (g instanceof Response) return g;
  const parsed = assertionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  try {
    const r = await confirmPasskeyNow(g.deps, { userId: g.userId, body: parsed.data });
    if (!r.ok) return json({ error: r.error, message: r.message }, r.status);
    return json({ ok: true });
  } catch {
    logError("passkey_confirm_failed");
    return errors.server();
  }
}
