import "server-only";
import { recoveryCompletedEmail, recoveryRequestedEmail, sendSecurityEmail } from "@/lib/notify/security-email";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { supabaseChallengeRepo } from "@/server/repositories/challenges";
import { supabaseRpc } from "@/server/payments";
import type { Notifier, RecoveryDeps } from "@/server/services/wallet-change";

/** Sends to the email on the Auth account. Returns not_configured when SMTP is not set, never "sent". */
const notify: Notifier = async (kind, info) => {
  const { data } = await adminClient().auth.admin.getUserById(info.userId);
  const to = data.user?.email;
  if (!to) return "failed";
  return sendSecurityEmail(
    kind === "request"
      ? recoveryRequestedEmail({ to, newAddress: info.newAddress, completesAt: info.completesAt ?? "", merchantReview: Boolean(info.merchantReview) })
      : recoveryCompletedEmail({ to, newAddress: info.newAddress }),
  );
};

export function walletChangeDeps(): RecoveryDeps {
  const env = serverEnv();
  return {
    repo: supabaseChallengeRepo,
    config: { domain: env.SIWS_DOMAIN, uri: env.SIWS_URI, secret: env.RATE_LIMIT_SECRET },
    rpc: supabaseRpc,
    notify,
  };
}
