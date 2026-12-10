import { json } from "@/lib/api/respond";
import { supabaseRpc } from "@/server/payments";
import { guardAdminRoute } from "@/server/admin/guard";

/**
 * `requests`: merchant recovery requests waiting for review (unchanged). `history`: recent merchant requests
 * in every state. Non admins get the same 404 as an unknown route.
 */
export async function GET(request: Request) {
  const guard = await guardAdminRoute(request, ["read"]);
  if ("response" in guard) return guard.response;
  const admin = guard.admin;
  const [requests, history] = await Promise.all([
    supabaseRpc("admin_wallet_recovery_queue", { p_admin: admin.id }),
    supabaseRpc("admin_wallet_recovery_history", { p_admin: admin.id }),
  ]);
  return json({ requests, history });
}
