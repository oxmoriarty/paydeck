import type { Metadata } from "next";
import { ResetRequestForm } from "@/features/auth/reset-form";

export const metadata: Metadata = { title: "Reset password" };

export default function ResetPasswordPage() {
  return <ResetRequestForm />;
}
