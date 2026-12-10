import "server-only";
import { notFound } from "next/navigation";
import { AdminReviewStore } from "@/lib/admin/review";
import { supabaseRpc } from "@/server/payments";
import { currentUser } from "@/server/services/session";

export const adminReviewStore = () => new AdminReviewStore(supabaseRpc);

/**
 * Server side admin check. The user id comes from Supabase Auth getUser (validated with the auth
 * server) and is looked up in the admin_users table. Client metadata, JWT user_metadata, profile
 * account types and merchant status are never consulted.
 */
export async function adminUser(): Promise<{ id: string } | null> {
  const user = await currentUser();
  if (!user) return null;
  try {
    return (await adminReviewStore().isAdmin(user.id)) ? { id: user.id } : null;
  } catch {
    return null;
  }
}

/** For pages. Non admins get the same 404 as a route that does not exist. */
export async function requireAdminPage() {
  const admin = await adminUser();
  if (!admin) notFound();
  return admin;
}
