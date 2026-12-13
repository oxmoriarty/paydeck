import { errors, json } from "@/lib/api/respond";
import { registrationSchema } from "@/lib/passkey/schemas";
import { registerPasskey } from "@/lib/passkey/service";
import { logError } from "@/lib/log";
import { guardPasskey } from "@/server/passkey/guard";

/** Stores a newly created passkey. It does nothing until it passes one assertion (the enable step). */
export async function POST(request: Request) {
  const g = await guardPasskey(request);
  if (g instanceof Response) return g;
  const parsed = registrationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  try {
    const r = await registerPasskey(g.deps, { userId: g.userId, body: parsed.data });
    if (!r.ok) return json({ error: r.error, message: r.message }, r.status);
    return json({ ok: true });
  } catch {
    logError("passkey_register_failed");
    return errors.server();
  }
}
