import { errors, json } from "@/lib/api/respond";
import { adminReviewStore } from "@/server/admin";
import { guardAdminRoute } from "@/server/admin/guard";

/** Payments in Requires Review. Non admins receive 404 so the surface is not discoverable. */
export async function GET(request: Request) {
  const guard = await guardAdminRoute(request, ["read"]);
  if ("response" in guard) return guard.response;
  const admin = guard.admin;
  try {
    return json({ items: await adminReviewStore().queue(admin.id) });
  } catch {
    return errors.server();
  }
}
