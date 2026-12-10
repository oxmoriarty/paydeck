import Link from "next/link";
import { Card, PageShell } from "@/components/ui";

export default function NotFound() {
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Page not found</h1>
        <p className="text-sm text-muted">The link may be wrong, expired, or private to another account.</p>
        <Link href="/" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
          Go to the home page
        </Link>
      </Card>
    </PageShell>
  );
}
