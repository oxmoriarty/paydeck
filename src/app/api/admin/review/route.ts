import { errors, json } from "@/lib/api/respond";
import { adminReviewStore, adminUser } from "@/server/admin";

/** Payments in Requires Review. Non admins receive 404 so the surface is not discoverable. */
export async function GET() {
  const admin = await adminUser();
  if (!admin) return json({ error: "not_found", message: "Not found." }, 404);
  try {
    return json({ items: await adminReviewStore().queue(admin.id) });
  } catch {
    return errors.server();
  }
}
