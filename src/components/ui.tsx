import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

export function Button({
  variant = "primary",
  loading = false,
  className = "",
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary"; loading?: boolean }) {
  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";
  const styles =
    variant === "primary"
      ? "bg-primary text-primary-text hover:bg-[#c8ff5c]"
      : "border border-border bg-surface text-fg hover:bg-[#222226]";
  return (
    <button type={type} className={`${base} ${styles} ${className}`} disabled={disabled || loading} {...rest}>
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  error,
  id,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string; id: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className="min-h-11 w-full rounded-lg border border-border bg-bg px-3 text-sm placeholder:text-muted"
        {...rest}
      />
      {error ? (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Notice({ tone, children }: { tone: "error" | "success" | "info"; children: ReactNode }) {
  const Icon = tone === "success" ? CheckCircle2 : AlertCircle;
  const color = tone === "error" ? "text-danger" : tone === "success" ? "text-primary" : "text-accent";
  return (
    <div role={tone === "error" ? "alert" : "status"} className="flex gap-2 rounded-lg border border-border bg-bg p-3 text-sm">
      <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-border bg-surface p-6 sm:p-8 ${className}`}>{children}</div>;
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-2 text-sm" aria-label="Progress">
      {steps.map((s, i) => {
        const state = i < current ? "done" : i === current ? "current" : "todo";
        return (
          <li
            key={s}
            aria-current={state === "current" ? "step" : undefined}
            className={state === "current" ? "font-semibold text-fg" : state === "done" ? "text-accent" : "text-muted"}
          >
            <span className="tabular-nums">{i + 1}.</span> {s}
          </li>
        );
      })}
    </ol>
  );
}

export function PageShell({ children }: { children: ReactNode }) {
  return <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-6 px-4 py-10">{children}</main>;
}

export type BadgeStatus = "Processing" | "Paid" | "Underpaid" | "Failed" | "Expired" | "Requires review" | "Awaiting Payment";

const BADGE_TONE: Record<BadgeStatus, string> = {
  Paid: "border-primary/40 text-primary",
  Processing: "border-accent/40 text-accent",
  "Awaiting Payment": "border-accent/40 text-accent",
  Underpaid: "border-danger/40 text-danger",
  Failed: "border-danger/40 text-danger",
  "Requires review": "border-danger/40 text-danger",
  Expired: "border-border text-muted",
};

/** Status text always accompanies color so state is not conveyed by color alone. */
export function StatusBadge({ status }: { status: BadgeStatus }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${BADGE_TONE[status]}`}>{status}</span>;
}
