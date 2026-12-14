import type { Metadata } from "next";
import { CheckCircle2, Info } from "lucide-react";
import { CardShell, IconCircle } from "@/components/auth-shell";

export const metadata: Metadata = { title: "Email verified" };
export const dynamic = "force-dynamic";

const LINK = "inline-flex min-h-11 items-center px-2 text-sm text-muted hover:text-fg";

/** Result page for an email confirmation link. It reads no session and says nothing about any account. */
export default async function VerifiedPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  const used = (await searchParams).result === "used";
  return (
    <CardShell>
      {used ? <IconCircle icon={Info} /> : <IconCircle icon={CheckCircle2} />}
      <h1 className="text-xl font-semibold">{used ? "Link already used" : "Email verified"}</h1>
      <p className="text-sm text-muted">
        {used
          ? "This link was already used. If you've verified, go back to Paydeck and tap I've verified, or log in."
          : "Go back to Paydeck and tap I've verified."}
      </p>
      <a className={LINK} href="/login">
        {used ? "Log in" : "Continue here"}
      </a>
    </CardShell>
  );
}
