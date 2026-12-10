import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { sessionClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  if (!sameOrigin(request, serverEnv().NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const supabase = await sessionClient();
  await supabase.auth.signOut();
  return json({ ok: true });
}
