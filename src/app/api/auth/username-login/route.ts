import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { hmacHex } from "@/lib/security/hash";
import { clientIp, hashIp } from "@/lib/security/ip";
import { adminClient } from "@/lib/supabase/admin";
import { sessionClient } from "@/lib/supabase/server";
import { usernameLoginSchema } from "@/lib/validation/schemas";
import { normalizeUsername } from "@/lib/validation/username";
import { recordAudit } from "@/server/services/audit";
import { rateLimitStore } from "@/server/services/rate-limit-store";

const GENERIC_FAILURE = { error: "invalid_credentials", message: "Username or password is incorrect." };

export async function POST(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();

  const parsed = usernameLoginSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();

  const normalized = normalizeUsername(parsed.data.username);
  const ip = clientIp(request.headers);
  const ipHash = hashIp(env.RATE_LIMIT_SECRET, ip);
  const allowed = await checkRateLimits(rateLimitStore(), [
    { policy: POLICIES.usernameLoginIp, subject: ipHash },
    { policy: POLICIES.usernameLoginAccount, subject: hmacHex(env.RATE_LIMIT_SECRET, `u:${normalized}`).slice(0, 32) },
  ]);
  if (!allowed) {
    await recordAudit({ type: "rate_limited", ipHash, metadata: { route: "username-login" } });
    return errors.rateLimited();
  }

  // Resolve the auth email on the server only. It is never returned or logged.
  const db = adminClient();
  const { data: profile } = await db.from("profiles").select("id").eq("username_normalized", normalized).maybeSingle();
  let email: string | undefined;
  if (profile) {
    const { data } = await db.auth.admin.getUserById(profile.id as string);
    email = data.user?.email ?? undefined;
  }

  const supabase = await sessionClient();
  // Unknown usernames still run a sign in attempt against a reserved address so the
  // response shape and timing stay close to a wrong password.
  const { error } = await supabase.auth.signInWithPassword({
    email: email ?? "no-such-user@invalid.paydeck.test",
    password: parsed.data.password,
  });

  if (!email || error) {
    await recordAudit({ type: "login_failed", ipHash, metadata: { method: "username_password" } });
    return json(GENERIC_FAILURE, 401);
  }
  await recordAudit({ type: "login_success", actorUserId: profile?.id as string, ipHash, metadata: { method: "username_password" } });
  return json({ ok: true });
}
