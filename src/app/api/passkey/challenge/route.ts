import { errors, json } from "@/lib/api/respond";
import { challengeRequestSchema } from "@/lib/passkey/schemas";
import { issueChallenge } from "@/lib/passkey/service";
import { logError } from "@/lib/log";
import { guardPasskey } from "@/server/passkey/guard";

/** Issues a single use challenge for one purpose. A send challenge is bound to the payment or refund reference. */
export async function POST(request: Request) {
  const g = await guardPasskey(request);
  if (g instanceof Response) return g;
  const parsed = challengeRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  try {
    const r = await issueChallenge(g.deps, { userId: g.userId, purpose: parsed.data.purpose, reference: parsed.data.reference });
    if ("ok" in r) return json({ error: r.error, message: r.message }, r.status);
    return json(r);
  } catch {
    logError("passkey_challenge_failed");
    return errors.server();
  }
}
