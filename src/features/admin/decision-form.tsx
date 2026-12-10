"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";

const ACTIONS = [
  ["verified_successful", "Verified successful (re-runs on-chain verification)"],
  ["verified_failed", "Verified failed"],
  ["unresolved", "Unresolved"],
  ["potentially_suspicious", "Potentially suspicious"],
] as const;

export function DecisionForm({ reference }: { reference: string }) {
  const router = useRouter();
  const [action, setAction] = useState<string>("unresolved");
  const [explanation, setExplanation] = useState("");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success" | "info"; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const evidenceRefs = evidence.split("\n").map((l) => l.trim()).filter(Boolean);
    const res = await fetch(`/api/admin/review/${encodeURIComponent(reference)}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, explanation, evidenceRefs }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMessage({ tone: "error", text: body.message ?? "The decision was not recorded." });
    const status = body.resultingStatus as string;
    setMessage({
      tone: status === "requires_review" ? "info" : "success",
      text: status === "requires_review" ? "Recorded. The payment remains in Requires Review." : `Recorded. The payment is now ${status}.`,
    });
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <label className="block">
        Outcome
        <select className="mt-1 block min-h-11 w-full rounded border border-border bg-transparent px-2" value={action} onChange={(e) => setAction(e.target.value)}>
          {ACTIONS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Explanation (10 to 2000 characters)
        <textarea className="mt-1 block w-full rounded border border-border bg-transparent p-2" rows={4} required minLength={10} maxLength={2000} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
      </label>
      <label className="block">
        Evidence references (one per line, for example an explorer link or ticket id)
        <textarea className="mt-1 block w-full rounded border border-border bg-transparent p-2" rows={3} required value={evidence} onChange={(e) => setEvidence(e.target.value)} />
      </label>
      <p className="text-muted">A payment can only become Paid through Paydeck&apos;s own finalized on-chain verification. This form cannot set it directly.</p>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <Button type="submit" disabled={busy}>
        {busy ? "Recording..." : "Record decision"}
      </Button>
    </form>
  );
}
