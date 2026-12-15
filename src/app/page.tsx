import { DataAttribution } from "@/components/data-attribution";
import { ArrowRight, Link2, Network, ShieldCheck, UserRound, Wallet, Receipt, Eye } from "lucide-react";
import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
import { HeroMockup, InvoiceMockup } from "@/features/landing/mockups";

const gradientCta =
  "lp-gradient-bg inline-flex items-center justify-center gap-2 rounded-2xl font-semibold text-primary-text shadow-lg shadow-primary/20 transition hover:-translate-y-0.5 hover:shadow-primary/40 motion-reduce:transition-none motion-reduce:hover:translate-y-0";
const outlineCta =
  "inline-flex h-14 items-center justify-center rounded-2xl border border-border bg-surface/60 px-8 text-base font-semibold hover:bg-surface";

const FEATURES = [
  { icon: UserRound, title: "Pay by username", text: "Type a name. There are no wallet addresses to copy." },
  { icon: Network, title: "Pay with the token you hold", text: "Eligible tokens are converted to USDC through Jupiter. Fees are shown before you sign." },
  { icon: ShieldCheck, title: "You stay in control", text: "You approve every payment in your own wallet. Paydeck never holds your funds or keys." },
];

const STEPS = [
  { n: "01", title: "Create your account", text: "Sign up with your email and a password." },
  { n: "02", title: "Pick a username", text: "This is the name people use to pay you." },
  { n: "03", title: "Connect your wallet", text: "Use Phantom, Solflare and other supported wallets." },
  { n: "04", title: "Pay or get paid", text: "Enter an amount, pick a token and approve in your wallet." },
];

const INVOICE_POINTS = [
  { icon: Receipt, text: "Invoice in NGN, USD or EUR. You are paid in USDC." },
  { icon: Link2, text: "Share a link or a QR code. Payers check out as a guest, with no account." },
  { icon: ShieldCheck, text: "An invoice is marked Paid only after Paydeck checks the payment on Solana." },
];

const TRUST = [
  { icon: Wallet, title: "Non custodial", text: "You sign every payment in your own wallet. Paydeck never stores your private keys." },
  { icon: ShieldCheck, title: "Verified on Solana", text: "A payment counts only after Paydeck checks the finalized transaction itself." },
  { icon: Eye, title: "Clear fees", text: "Swap fees, network fees and price impact are shown before you approve." },
];

export default function Home() {
  const year = new Date().getFullYear();
  return (
    <>
      <header className="sticky top-0 z-40 border-b border-border bg-bg/80 backdrop-blur">
        <nav aria-label="Main" className="mx-auto flex h-[72px] max-w-6xl items-center justify-between gap-4 px-4 md:px-8">
          <BrandLogo />
          <div className="flex items-center gap-1 sm:gap-3">
            <Link href="/login" className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-medium text-muted hover:text-fg">
              Log in
            </Link>
            <Link href="/signup" className={`${gradientCta} min-h-11 px-4 text-sm`}>
              Get started
            </Link>
          </div>
        </nav>
      </header>

      <main className="overflow-x-clip">
        <section className="lp-mesh">
          <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 pb-16 pt-14 md:grid-cols-2 md:px-8 md:pb-24 md:pt-24">
            <div className="space-y-6">
              <h1 className="text-[2.75rem] font-semibold leading-[1.05] tracking-tight lg:text-[4.25rem]">
                Pay anyone by username.
                <span className="lp-gradient-text block">They get USDC.</span>
              </h1>
              <p className="max-w-md text-lg text-muted">
                Pay with SOL or another eligible token. The recipient gets USDC, or the exact token if you choose Send as is, straight to their own wallet.
              </p>
              <div className="flex flex-col gap-3 sm:flex-row">
                <Link href="/signup" className={`${gradientCta} h-14 px-8 text-base`}>
                  Get started
                  <ArrowRight className="size-5" aria-hidden />
                </Link>
                <a href="#how-it-works" className={outlineCta}>
                  See how it works
                </a>
              </div>
              <p className="max-w-md text-sm text-muted">Paying an invoice? Open the link or scan its QR code with your camera.</p>
            </div>
            <HeroMockup />
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-20 md:px-8">
          <h2 className="lp-reveal text-center text-3xl font-semibold tracking-tight md:text-4xl">Simple by design.</h2>
          <ul className="mt-12 grid gap-6 md:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="lp-reveal lp-lift rounded-3xl border border-border bg-surface p-7 shadow-lg shadow-black/20">
                <span className="lp-icon flex size-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                  <Icon className="size-6" aria-hidden />
                </span>
                <h3 className="mt-5 text-lg font-semibold">{title}</h3>
                <p className="mt-2 text-sm text-muted">{text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="how-it-works" className="scroll-mt-20 border-y border-border bg-black/40">
          <div className="mx-auto max-w-6xl px-4 py-20 md:px-8">
            <h2 className="lp-reveal text-center text-3xl font-semibold tracking-tight md:text-4xl">Four steps. That&apos;s it.</h2>
            <ol className="mt-12 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-0">
              {STEPS.map((s, i) => (
                <li key={s.n} className="lp-reveal lp-step relative lg:px-6 lg:first:pl-0 lg:last:pr-0">
                  {i < STEPS.length - 1 ? <span aria-hidden className="absolute right-0 top-8 hidden h-px w-6 bg-border lg:block" /> : null}
                  <span aria-hidden className="lp-num lp-gradient-text block text-6xl font-semibold">
                    {s.n}
                  </span>
                  <h3 className="mt-3 text-lg font-semibold">
                    <span className="sr-only">Step {i + 1}: </span>
                    {s.title}
                  </h3>
                  <p className="mt-2 text-sm text-muted">{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-20 md:px-8 lg:grid-cols-2">
          <div className="lp-reveal space-y-6">
            <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">Selling something? Send an invoice.</h2>
            <ul className="space-y-4">
              {INVOICE_POINTS.map(({ icon: Icon, text }) => (
                <li key={text} className="flex gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="pt-2 text-muted">{text}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="lp-reveal">
            <InvoiceMockup />
          </div>
        </section>

        <section id="security" className="lp-gradient-bg relative scroll-mt-20 overflow-hidden text-primary-text">
          <div aria-hidden className="absolute -left-20 -top-20 size-72 rounded-full bg-white/25 blur-3xl" />
          <div aria-hidden className="absolute -bottom-24 right-0 size-80 rounded-full bg-white/20 blur-3xl" />
          <div className="relative mx-auto max-w-6xl px-4 py-20 md:px-8">
            <h2 className="lp-reveal text-center text-3xl font-semibold tracking-tight md:text-4xl">Built to be trusted with your money.</h2>
            <ul className="mt-12 grid gap-8 md:grid-cols-3">
              {TRUST.map(({ icon: Icon, title, text }) => (
                <li key={title} className="lp-reveal text-center md:text-left">
                  <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-black/15 md:mx-0">
                    <Icon className="size-6" aria-hidden />
                  </span>
                  <h3 className="mt-5 text-lg font-semibold">{title}</h3>
                  <p className="mt-2 text-sm font-medium text-primary-text/85">{text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="bg-black/40 px-4 py-20 md:px-8">
          <div className="lp-reveal mx-auto max-w-4xl rounded-3xl border border-border bg-surface px-6 py-14 text-center shadow-lg shadow-black/20">
            <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">Your first payment is a minute away.</h2>
            <p className="mx-auto mt-3 max-w-md text-muted">Create an account, pick a username and connect your wallet.</p>
            <Link href="/signup" className={`${gradientCta} mt-8 h-14 px-8 text-base`}>
              Get started
              <ArrowRight className="size-5" aria-hidden />
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto max-w-6xl px-4 py-12 md:px-8">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-2 lg:col-span-2">
              <BrandLogo className="-ml-2" />
              <p className="max-w-xs text-sm text-muted">Payments on Solana, settled in USDC.</p>
            </div>
            <nav aria-label="Product">
              <h2 className="text-sm font-semibold">Product</h2>
              <ul className="mt-2 space-y-1 text-sm text-muted">
                <li>
                  <a href="#how-it-works" className="inline-flex min-h-11 items-center hover:text-fg">
                    How it works
                  </a>
                </li>
                <li>
                  <a href="#security" className="inline-flex min-h-11 items-center hover:text-fg">
                    Security
                  </a>
                </li>
              </ul>
            </nav>
            <nav aria-label="Account">
              <h2 className="text-sm font-semibold">Account</h2>
              <ul className="mt-2 space-y-1 text-sm text-muted">
                <li>
                  <Link href="/login" className="inline-flex min-h-11 items-center hover:text-fg">
                    Log in
                  </Link>
                </li>
                <li>
                  <Link href="/signup" className="inline-flex min-h-11 items-center hover:text-fg">
                    Get started
                  </Link>
                </li>
              </ul>
            </nav>
          </div>
          <div className="mt-10 flex flex-col gap-2 border-t border-border pt-6 text-sm text-muted sm:flex-row sm:justify-between">
            <span>© {year} Paydeck</span>
            <span className="flex flex-col gap-1 sm:items-end">
              <span>Built on Solana.</span>
              <DataAttribution />
            </span>
          </div>
        </div>
      </footer>
    </>
  );
}
