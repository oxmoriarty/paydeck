import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageShell } from "@/components/ui";
import { UpdatePasswordForm } from "@/features/auth/reset-form";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "New password" };
export const dynamic = "force-dynamic";

export default async function UpdatePasswordPage() {
  if (!(await currentUser())) redirect("/login?error=link");
  return (
    <PageShell>
      <UpdatePasswordForm />
    </PageShell>
  );
}
