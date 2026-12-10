import { json } from "@/lib/api/respond";
import { supabaseRpc } from "@/server/payments";
import { adminUser } from "@/server/admin";

/** Merchant recovery requests waiting for review. Non admins get the same 404 as an unknown route. */
export async function GET() {
  const admin = await adminUser();
  if (!admin) return json({ error: "not_found", message: "Not found." }, 404);
  return json({ requests: await supabaseRpc("admin_wallet_recovery_queue", { p_admin: admin.id }) });
}
