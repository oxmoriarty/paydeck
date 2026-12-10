"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Notice } from "@/components/ui";

export function CancelInvoiceButton({ reference }: { reference: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="space-y-2">
      <Button
        variant="secondary"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          const res = await fetch(`/api/invoices/${reference}/cancel`, { method: "POST" });
          const data = await res.json().catch(() => ({}));
          setBusy(false);
          if (!res.ok) return setError(data.message ?? "Could not cancel this invoice.");
          router.refresh();
        }}
      >
        Cancel invoice
      </Button>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
