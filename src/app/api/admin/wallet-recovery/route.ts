import { json } from "@/lib/api/respond";
import { supabaseRpc } from "@/server/payments";
import { guardAdminRoute } from "@/server/admin/guard";

/** Merchant recovery requests waiting for review. Non admins get the same 404 as an unknown route. */
export async function GET(request: Request) {
  const guard = await guardAdminRoute(request, ["read"]);
  if ("response" in guard) return guard.response;
  const admin = guard.admin;
  return json({ requests: await supabaseRpc("admin_wallet_recovery_queue", { p_admin: admin.id }) });
}
