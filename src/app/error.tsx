"use client";

import { Button, Card, PageShell } from "@/components/ui";

/** Last resort boundary. Shows no error details; the server log carries the diagnosis. */
export default function ErrorBoundary({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <PageShell>
      <Card className="space-y-4">
        <h1 className="text-2xl font-semibold">Something went wrong</h1>
        <p className="text-sm text-muted">
          This page could not load. If you were paying, check your wallet and the receipt before trying again. A payment is only confirmed after Solana finalizes it.
        </p>
        <Button onClick={reset}>Try again</Button>
      </Card>
    </PageShell>
  );
}
