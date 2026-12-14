import Link from "next/link";
import type { InputHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** Paydeck wordmark. There is no separate logo file, so the brand is the name in the brand style. */
export function AuthLogo() {
  return (
    <Link href="/" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-lg font-semibold">
      <span className="size-3 rounded-sm bg-primary" aria-hidden />
      Paydeck
    </Link>
  );
}

/**
 * Plain full height page for log in and sign up: logo at the top, one narrow column centered in the
 * remaining space. Side padding is larger on phones. Everything else is left empty on purpose.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-6 py-6 md:px-8">
      <header>
        <AuthLogo />
      </header>
      <main className="flex w-full max-w-[22rem] flex-1 flex-col justify-center gap-4 py-10">{children}</main>
    </div>
  );
}

/** Shared control height: 48px on phones, 44px (the minimum tap target) from 768px up. */
export const AUTH_CONTROL = "h-12 md:h-11";

/** Input with a visually hidden label (the placeholder is only a hint, the label is what assistive tech reads). */
export function AuthField({ id, label, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; error?: string }) {
  return (
    <div>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        placeholder={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={`${AUTH_CONTROL} w-full rounded-lg border border-border bg-bg px-3 text-base placeholder:text-muted md:text-sm`}
        {...rest}
      />
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-xs text-muted" role="separator" aria-label="or">
      <span className="h-px flex-1 bg-border" aria-hidden />
      OR
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  );
}

/**
 * Card page for the password reset steps. The page behind is the dimmed, blurred wordmark. On phones the
 * card is a bottom sheet with large top corners, from 768px it is a compact centered card. It is a plain
 * page section, not a modal, so focus is never trapped.
 */
export function CardShell({ children, header, wide = false }: { children: ReactNode; header?: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col bg-black/60">
      <div className="flex justify-center px-6 py-6 blur-sm" aria-hidden>
        <span className="inline-flex min-h-11 items-center gap-2 px-2 text-lg font-semibold">
          <span className="size-3 rounded-sm bg-primary" />
          Paydeck
        </span>
      </div>
      {header && <div className="flex justify-center px-4 pb-2 md:px-8">{header}</div>}
      <main className="flex flex-1 items-end justify-center md:items-center md:px-8 md:pb-16">
        <section className={`sheet-up flex w-full flex-col items-center gap-4 rounded-t-3xl border border-border bg-surface px-6 pb-8 pt-8 text-center shadow-2xl ${wide ? "md:max-w-[26.25rem]" : "md:max-w-[21.25rem]"} md:rounded-xl md:pb-6 md:pt-6`}>
          {children}
        </section>
      </main>
    </div>
  );
}

/** Filled circle in the brand accent with one icon. */
export function IconCircle({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-16 items-center justify-center rounded-full bg-primary text-primary-text md:size-10" aria-hidden>
      <Icon className="size-8 md:size-5" />
    </span>
  );
}

/** Small rounded square tile with one icon, for cards that need a quieter mark than IconCircle. */
export function IconTile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-10 items-center justify-center rounded-lg bg-primary/15 text-primary" aria-hidden>
      <Icon className="size-5" />
    </span>
  );
}

/** Small row with an initial letter avatar and the signed-in email. */
export function EmailRow({ email }: { email: string }) {
  return (
    <p className="flex max-w-full items-center gap-2 text-sm text-muted">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-border text-xs font-semibold uppercase text-fg" aria-hidden>
        {email.charAt(0)}
      </span>
      <span className="truncate">{email}</span>
    </p>
  );
}
