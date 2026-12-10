import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { sessionClient } from "@/lib/supabase/server";
import { emailCodeSchema } from "@/lib/validation/schemas";
import { supabaseRpc } from "@/server/payments";
import { recordEmailVerification } from "@/server/services/wallet-change";
import { guardWalletChange } from "@/server/wallet-change/guard";

/** Step 3, part two. A valid code for the registered email records a short lived, single use proof. */
export async function POST(request: Request) {
  const g = await guardWalletChange(request, { fresh: true });
  if (g instanceof Response) return g;
  if (!g.user.email) return errors.forbidden();
  const parsed = emailCodeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const supabase = await sessionClient();
  const { data, error } = await supabase.auth.verifyOtp({ email: g.user.email, token: parsed.data.code, type: "email" });
  if (error || data.user?.id !== g.user.id) {
    return json({ error: "code_invalid", message: "That code is not valid or has expired." }, 400);
  }
  try {
    await recordEmailVerification(supabaseRpc, g.user.id);
  } catch (e) {
    logError("recovery_email_verify_record_failed", { code: (e as { code?: string })?.code ?? null });
    return errors.server();
  }
  return json({ ok: true });
}
