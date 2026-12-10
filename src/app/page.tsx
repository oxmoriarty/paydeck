import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-4 py-16">
      <p className="text-sm font-semibold text-accent">Paydeck</p>
      <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Get paid in USDC. Let people pay with the token they hold.</h1>
      <p className="max-w-xl text-muted">
        Paydeck is a non-custodial payment app on Solana. You receive USDC straight into your own wallet. Payers choose from eligible tokens.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/signup" className="inline-flex min-h-11 items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-text">
          Create account
        </Link>
        <Link href="/login" className="inline-flex min-h-11 items-center rounded-lg border border-border bg-surface px-5 text-sm font-semibold">
          Log in
        </Link>
      </div>
    </main>
  );
}
