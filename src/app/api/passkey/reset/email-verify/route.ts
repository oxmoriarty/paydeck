import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { recordResetEmailVerification } from "@/lib/passkey/reset";
import { sessionClient } from "@/lib/supabase/server";
import { emailCodeSchema } from "@/lib/validation/schemas";
import { guardPasskeyReset } from "@/server/passkey/reset-guard";
import { resetRpc } from "@/server/passkey/reset";

/** Step 2: a valid code for the registered email records a 15 minute, single use proof for the reset request. */
export async function POST(request: Request) {
  const g = await guardPasskeyReset(request);
  if (g instanceof Response) return g;
  const parsed = emailCodeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const supabase = await sessionClient();
  const { data, error } = await supabase.auth.verifyOtp({ email: g.email, token: parsed.data.code, type: "email" });
  if (error || data.user?.id !== g.userId) {
    return json({ error: "code_invalid", message: "That code is not valid or has expired." }, 400);
  }
  try {
    await recordResetEmailVerification(resetRpc, g.userId);
  } catch (e) {
    logError("passkey_reset_email_verify_record_failed", { code: (e as { code?: string })?.code ?? null });
    return errors.server();
  }
  return json({ ok: true });
}
