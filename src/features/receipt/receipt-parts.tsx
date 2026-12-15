import { Coins, ExternalLink, FileText, Send } from "lucide-react";
import type { ReactNode } from "react";
import { truncateMiddle, type ReceiptKind, type ReceiptModel, type ReceiptRow, type StatusTone } from "@/lib/receipt/model";
import { CopyValueButton, LocalTime } from "./receipt-client";

const TONE_CLASS: Record<StatusTone, { pill: string; dot: string }> = {
  success: { pill: "bg-primary/15 text-primary", dot: "bg-primary" },
  pending: { pill: "bg-accent/15 text-accent", dot: "bg-accent" },
  warn: { pill: "bg-amber-400/15 text-amber-300", dot: "bg-amber-300" },
  danger: { pill: "bg-danger/15 text-danger", dot: "bg-danger" },
};

const KIND_ICON: Record<ReceiptKind, typeof Send> = { payment: Send, invoice: FileText, guest_invoice: FileText, sent_as_is: Coins };

export function StatusPill({ status }: { status: ReceiptModel["status"] }) {
  const t = TONE_CLASS[status.tone];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${t.pill}`}>
      <span className={`size-1.5 rounded-full ${t.dot}`} aria-hidden />
      {status.label}
    </span>
  );
}

/** Type pill, the main amount, the viewer's local date and the status, on a dark card with a thin accent strip at the bottom. */
export function Hero({ model, about }: { model: ReceiptModel; about: string | null }) {
  const Icon = KIND_ICON[model.kind];
  return (
    <section aria-label="Summary" className="relative overflow-hidden rounded-2xl border border-border bg-surface bg-[linear-gradient(160deg,rgba(182,255,46,0.12),rgba(56,189,248,0.05)_55%,transparent)] px-5 pb-8 pt-5 text-center">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg/60 px-3 py-1 text-xs font-medium text-muted">
        <Icon className="size-3.5" aria-hidden />
        {model.typeLabel}
      </span>
      {model.amount && <p className="mt-4 break-words text-3xl font-bold tabular-nums">{model.amount}</p>}
      {about && <p className="mt-1 text-sm text-muted">{about}</p>}
      <p className="mt-2 min-h-5 text-sm text-muted">
        <LocalTime iso={model.iso} />
      </p>
      <div className="mt-3">
        <StatusPill status={model.status} />
      </div>
      <div className="absolute inset-x-0 bottom-0 h-1.5 bg-[linear-gradient(90deg,#b6ff2e,#38bdf8)]" aria-hidden />
    </section>
  );
}

function RowValue({ row, solscanUrl }: { row: ReceiptRow; solscanUrl: string | null }) {
  if (row.iso) return <LocalTime iso={row.iso} />;
  const text = row.truncate ? truncateMiddle(row.value) : row.value;
  return (
    <>
      <span className="break-words" title={row.truncate ? row.value : undefined}>
        {text}
      </span>
      {row.copy && <CopyValueButton value={row.copy} label={row.label} />}
      {row.id === "transaction" && solscanUrl && (
        <a href={solscanUrl} target="_blank" rel="noopener noreferrer" aria-label="View on Solscan" className="press inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-fg">
          <ExternalLink className="size-4" aria-hidden />
        </a>
      )}
    </>
  );
}

export function DetailRows({ model }: { model: ReceiptModel }) {
  return (
    <dl className="divide-y divide-border rounded-2xl border border-border bg-surface px-4">
      {model.details.map((row) => (
        <div key={row.id} className="flex items-center justify-between gap-4 py-2.5 text-sm">
          <dt className="shrink-0 text-muted">{row.label}</dt>
          <dd className="flex min-w-0 items-center justify-end gap-1 text-right font-medium">
            <RowValue row={row} solscanUrl={model.solscanUrl} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="px-1 text-sm font-semibold text-muted">{title}</h2>
      {children}
    </section>
  );
}
