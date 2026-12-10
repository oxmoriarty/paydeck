"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Notice } from "@/components/ui";

export function PublishInvoiceButton({ reference }: { reference: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="space-y-2">
      <Button
        loading={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          const res = await fetch(`/api/invoices/${reference}/publish`, { method: "POST" });
          const data = await res.json().catch(() => ({}));
          setBusy(false);
          if (!res.ok) return setError(data.message ?? "Could not publish this invoice.");
          router.refresh();
        }}
      >
        Publish invoice
      </Button>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
