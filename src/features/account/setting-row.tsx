import { ChevronDown, type LucideIcon } from "lucide-react";
import type { ReactNode, SelectHTMLAttributes } from "react";

/** One row of a Settings card: icon (phones), title, one short description, and a control on the right. */
export function SettingRow({
  icon: Icon,
  title,
  htmlFor,
  description,
  control,
  below,
}: {
  icon: LucideIcon;
  title: string;
  /** Renders the title as a label for the control with this id. */
  htmlFor?: string;
  description?: ReactNode;
  control?: ReactNode;
  /** Full width content under the row (forms, status, errors). */
  below?: ReactNode;
}) {
  const heading = htmlFor ? (
    <label htmlFor={htmlFor} className="block text-sm font-medium">
      {title}
    </label>
  ) : (
    <p className="text-sm font-medium">{title}</p>
  );
  return (
    <div className="px-4 py-2 md:px-5">
      <div className="flex min-h-14 items-center gap-3 md:min-h-12">
        <Icon className="size-5 shrink-0 text-muted md:hidden" aria-hidden strokeWidth={1.75} />
        <div className="min-w-0 flex-1">
          {heading}
          {description && <div className="truncate text-xs text-muted md:whitespace-normal">{description}</div>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {below && <div className="space-y-2 pb-2">{below}</div>}
    </div>
  );
}

/** A section header (small uppercase, muted) with its own rounded card. */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  const id = `settings-${title.toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="px-1 text-xs font-medium uppercase tracking-widest text-muted">
        {title}
      </h2>
      <div className="space-y-1 rounded-2xl border border-border bg-surface py-2">{children}</div>
    </section>
  );
}

/** Dark rounded select with a chevron. */
export function SettingSelect({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative inline-flex">
      <select
        className={`min-h-11 appearance-none rounded-xl border border-border bg-bg py-2 pl-3 pr-9 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 ${className}`}
        {...rest}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
    </span>
  );
}
