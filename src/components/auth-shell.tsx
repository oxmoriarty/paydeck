import Link from "next/link";
import type { InputHTMLAttributes, ReactNode } from "react";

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
