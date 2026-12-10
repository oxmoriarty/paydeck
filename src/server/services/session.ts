import "server-only";
import type { User } from "@supabase/supabase-js";
import { sessionClient } from "@/lib/supabase/server";

/** Validates the session with Supabase Auth (not just the cookie contents). */
export async function currentUser(): Promise<User | null> {
  const supabase = await sessionClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return data.user;
}

export function isEmailVerified(user: User): boolean {
  return Boolean(user.email_confirmed_at);
}
