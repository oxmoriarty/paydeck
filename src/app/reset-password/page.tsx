import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { ResetRequestForm } from "@/features/auth/reset-form";

export const metadata: Metadata = { title: "Reset password" };

export default function ResetPasswordPage() {
  return (
    <PageShell>
      <ResetRequestForm />
    </PageShell>
  );
}
