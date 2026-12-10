"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Notice } from "@/components/ui";

type RecoveryRequest = {
  id: string;
  user_id: string;
  username: string | null;
  business_name: string | null;
  old_address: string;
  new_address: string;
  requested_at: string;
  completes_at: string;
  merchant_review_state: string;
};

type HistoryItem = {
  id: string;
  user_id: string;
  username: string | null;
  business_name: string | null;
  new_address: string;
  requested_at: string;
  completes_at: string;
  state: string;
  completed_at: string | null;
  cancelled_at: string | null;
  reviewed_at: string | null;
};

type Msg = { tone: "error" | "success" | "info"; text: string };
type Pending = { id: string; decision: "approved" | "rejected" };

const STATE_LABEL: Record<string, string> = {
  pending: "Awaiting admin review",
  approved: "Approved",
  rejected: "Rejected",
};

const HISTORY_BADGE: Record<string, { label: string; cls: string }> = {
  pending_review: { label: "Pending review", cls: "border-amber-500 text-amber-600" },
  awaiting_cooldown: { label: "Approved, awaiting cooldown", cls: "border-blue-500 text-blue-600" },
  rejected: { label: "Rejected", cls: "border-red-500 text-red-600" },
  completed: { label: "Completed", cls: "border-green-600 text-green-700" },
  cancelled: { label: "Cancelled", cls: "border-border text-muted" },
};

const fmt = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
};

function RecoveryRow({ r, own, onDone }: { r: RecoveryRequest; own: boolean; onDone: (m: Msg, reload: boolean) => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [explanation, setExplanation] = useState("");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function confirm() {
    if (!pending || inFlight.current) return;
    const evidenceRefs = evidence.split("\n").map((l) => l.trim()).filter(Boolean);
    if (explanation.trim().length < 10) return setError(pending.decision === "rejected" ? "A rejection reason of at least 10 characters is required." : "An explanation of at least 10 characters is required.");
    if (evidenceRefs.length === 0) return setError("Add at least one evidence reference.");
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/wallet-recovery/${encodeURIComponent(r.id)}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: pending.decision, explanation: explanation.trim(), evidenceRefs }),
      });
      if (res.ok) return onDone({ tone: "success", text: `Recovery request ${pending.decision}.` }, true);
      if (res.status === 409) return onDone({ tone: "info", text: "This request changed state and can no longer be reviewed. The list was refreshed." }, true);
      if (res.status === 429) return setError("Too many requests. Wait a moment and try again.");
      if (res.status === 404) return setError("Not found or not authorized.");
      setError("The decision was not recorded. Check the fields and try again.");
    } catch {
      setError("Network error. The decision may not have been recorded. Reload the list to check.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <li className="space-y-2 py-3">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
        <dt className="text-muted">Merchant account</dt>
        <dd className="break-all">
          {r.business_name ? `${r.business_name} ` : ""}({r.username ?? r.user_id})
        </dd>
        <dt className="text-muted">Recovery state</dt>
        <dd>{STATE_LABEL[r.merchant_review_state] ?? r.merchant_review_state}</dd>
        <dt className="text-muted">Current wallet</dt>
        <dd className="break-all">{r.old_address}</dd>
        <dt className="text-muted">Requested replacement wallet</dt>
        <dd className="break-all">{r.new_address}</dd>
        <dt className="text-muted">Submitted</dt>
        <dd>{fmt(r.requested_at)}</dd>
        <dt className="text-muted">Cooldown ends</dt>
        <dd>{fmt(r.completes_at)}</dd>
      </dl>
      {own ? (
        <p className="text-muted">This is your own request. Another administrator must review it.</p>
      ) : !pending ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => setPending({ id: r.id, decision: "approved" })}>
            Approve
          </Button>
          <Button type="button" variant="secondary" onClick={() => setPending({ id: r.id, decision: "rejected" })}>
            Reject
          </Button>
        </div>
      ) : (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="font-semibold">
            {pending.decision === "approved"
              ? "Confirm approval. This does not move the wallet or shorten the 48 hour cooldown."
              : "Confirm rejection. The request is closed and the wallet will not change."}
          </p>
          <label className="block">
            {pending.decision === "rejected" ? "Rejection reason (required, 10 to 2000 characters)" : "Explanation (10 to 2000 characters)"}
            <textarea className="mt-1 block w-full rounded border border-border bg-transparent p-2" rows={3} maxLength={2000} value={explanation} onChange={(e) => setExplanation(e.target.value)} disabled={busy} />
          </label>
          <label className="block">
            Evidence references (one per line, at least one)
            <textarea className="mt-1 block w-full rounded border border-border bg-transparent p-2" rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} disabled={busy} />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" loading={busy} onClick={confirm}>
              {pending.decision === "approved" ? "Confirm approve" : "Confirm reject"}
            </Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setPending(null); setError(null); }}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function HistoryList({ items }: { items: HistoryItem[] }) {
  if (items.length === 0) return <p className="text-sm text-muted">No recent merchant recovery requests.</p>;
  return (
    <ul className="divide-y divide-border text-sm">
      {items.map((h) => {
        const badge = HISTORY_BADGE[h.state] ?? { label: h.state, cls: "border-border text-muted" };
        const when = h.state === "completed" ? h.completed_at : h.state === "cancelled" ? h.cancelled_at : h.state === "rejected" ? h.reviewed_at : null;
        return (
          <li key={h.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
            <span className="break-all">
              {h.business_name ? `${h.business_name} ` : ""}({h.username ?? h.user_id}), submitted {fmt(h.requested_at)}
              {when ? `, ${badge.label.toLowerCase()} ${fmt(when)}` : h.state === "awaiting_cooldown" ? `, cooldown ends ${fmt(h.completes_at)}` : ""}
            </span>
            <span className={`rounded border px-2 py-0.5 text-xs font-semibold ${badge.cls}`} data-state={h.state}>
              {badge.label}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function RecoveryReview({ adminId }: { adminId: string }) {
  const [items, setItems] = useState<RecoveryRequest[] | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Msg | null>(null);

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      const res = await fetch("/api/admin/wallet-recovery", { cache: "no-store" });
      if (!res.ok) throw new Error("bad_status");
      const body = (await res.json()) as { requests?: RecoveryRequest[]; history?: HistoryItem[] };
      setItems(Array.isArray(body.requests) ? body.requests : []);
      setHistory(Array.isArray(body.history) ? body.history : []);
    } catch {
      setItems(null);
      setLoadError("Could not load recovery requests.");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">Merchant wallet recovery requests</h2>
      <h3 className="font-semibold">Pending review</h3>
      <p className="text-sm text-muted">Approval is required before a merchant recovery can complete, and the 48 hour cooldown still applies. Every decision is audited.</p>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {loadError ? (
        <div className="space-y-2">
          <Notice tone="error">{loadError}</Notice>
          <Button type="button" variant="secondary" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      ) : items === null ? (
        <p className="text-sm text-muted" role="status">
          Loading recovery requests...
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted">No merchant recovery requests are waiting for review.</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {items.map((r) => (
            <RecoveryRow
              key={r.id}
              r={r}
              own={r.user_id === adminId}
              onDone={(m, reload) => {
                setMessage(m);
                if (reload) void load();
              }}
            />
          ))}
        </ul>
      )}
      {items !== null && (
        <>
          <h3 className="pt-2 font-semibold">Recent history</h3>
          <HistoryList items={history} />
        </>
      )}
    </div>
  );
}
