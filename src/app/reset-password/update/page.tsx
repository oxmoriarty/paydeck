import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { UpdatePasswordForm } from "@/features/auth/reset-form";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "New password" };
export const dynamic = "force-dynamic";

export default async function UpdatePasswordPage() {
  const user = await currentUser();
  if (!user) redirect("/login?error=link");
  return <UpdatePasswordForm email={user.email ?? ""} />;
}
