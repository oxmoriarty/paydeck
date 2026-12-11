import { ArrowRightLeft, Link2, QrCode, Receipt, ShieldCheck, UserRound, Wallet } from "lucide-react";
import Link from "next/link";
import { QrScanner } from "@/features/scanner/qr-scanner";
import { InvoiceMockup, PaymentReviewMockup } from "@/features/landing/mockups";

const primaryCta = "inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-text hover:bg-[#c8ff5c]";
const secondaryCta = "inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-surface px-5 text-sm font-semibold hover:bg-[#222226]";

const STEPS = [
  { title: "Choose who to pay", text: "Enter a Paydeck username, scan a QR code, or open an invoice link." },
  { title: "Choose a token", text: "Pick from the eligible tokens in your wallet. Paydeck shows the estimate and the fees before you sign." },
  { title: "Review and pay", text: "Approve in your own wallet. The recipient gets USDC once Solana finalizes the payment." },
];

const CAPABILITIES = [
  { icon: UserRound, title: "Pay by username", text: "Send to a name instead of a wallet address." },
  { icon: ArrowRightLeft, title: "Pay with eligible tokens", text: "Tokens are checked for liquidity and safety before they can be used." },
  { icon: Wallet, title: "Receive USDC", text: "Funds land in the wallet you verified, not in a Paydeck balance." },
  { icon: Receipt, title: "Merchant invoices", text: "Invoice in NGN, USD or EUR and settle in USDC." },
  { icon: Link2, title: "Payment links", text: "Share a link. Payers can check out without an account." },
  { icon: QrCode, title: "QR checkout", text: "Show a QR code for in person payments." },
];

export default function Home() {
  return (
    <>
      <header className="border-b border-border">
        <nav aria-label="Main" className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <Link href="/" className="inline-flex min-h-11 items-center text-lg font-semibold">
            Paydeck
          </Link>
          <div className="flex items-center gap-2">
            <Link href="/login" className="inline-flex min-h-11 items-center px-3 text-sm font-semibold">
              Sign in
            </Link>
            <Link href="/signup" className={primaryCta}>
              Get started
            </Link>
          </div>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-5xl gap-10 px-4 py-14 lg:grid-cols-2 lg:items-center lg:py-20">
          <div className="space-y-6">
            <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Get paid in USDC. Let people pay with the token they hold.</h1>
            <p className="max-w-md text-muted">Paydeck turns a payment from an eligible token into USDC in your own wallet. Share a username, a link or a QR code.</p>
            <div className="flex flex-wrap gap-3">
              <Link href="/signup" className={primaryCta}>
                Create account
              </Link>
              <a href="#how-it-works" className={secondaryCta}>
                See how it works
              </a>
            </div>
            <QrScanner authenticated={false} />
            <p className="text-sm text-muted">
              Paying an invoice? Open the link you were sent. You do not need an account.
            </p>
          </div>
          <PaymentReviewMockup />
        </section>

        <section id="how-it-works" className="border-t border-border">
          <div className="mx-auto max-w-5xl space-y-8 px-4 py-14">
            <h2 className="text-2xl font-semibold">How it works</h2>
            <ol className="grid gap-4 sm:grid-cols-3">
              {STEPS.map((s, i) => (
                <li key={s.title} className="space-y-2 rounded-2xl border border-border bg-surface p-5">
                  <span className="text-sm font-semibold text-accent tabular-nums">Step {i + 1}</span>
                  <h3 className="font-semibold">{s.title}</h3>
                  <p className="text-sm text-muted">{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto max-w-5xl space-y-8 px-4 py-14">
            <h2 className="text-2xl font-semibold">What you can do</h2>
            <ul className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
              {CAPABILITIES.map(({ icon: Icon, title, text }) => (
                <li key={title} className="flex gap-3">
                  <Icon className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                  <div>
                    <h3 className="font-semibold">{title}</h3>
                    <p className="text-sm text-muted">{text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto grid max-w-5xl gap-10 px-4 py-14 lg:grid-cols-2 lg:items-center">
            <div className="space-y-4">
              <h2 className="text-2xl font-semibold">Invoices that show where they stand</h2>
              <p className="text-muted">
                Create an invoice in the currency you quote in. Paydeck works out the USDC amount, tracks the payment, and marks an invoice Paid only after it checks the transfer on Solana.
              </p>
              <p className="text-muted">If a payment arrives below the minimum, the invoice shows as Underpaid. A refund is a separate payment that you start and sign.</p>
              <Link href="/signup" className={`${secondaryCta} w-fit`}>
                Start as a merchant
              </Link>
            </div>
            <InvoiceMockup />
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto flex max-w-5xl gap-4 px-4 py-14">
            <ShieldCheck className="mt-1 size-6 shrink-0 text-accent" aria-hidden />
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold">You stay in control</h2>
              <p className="max-w-2xl text-muted">
                You connect your own wallet and approve every transaction yourself. Paydeck never holds your funds or your keys. Not every token or wallet is supported, and Paydeck tells you before you pay when a token is not available.
              </p>
            </div>
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto max-w-5xl space-y-5 px-4 py-14">
            <h2 className="text-3xl font-semibold">Ready to get paid in USDC?</h2>
            <div className="flex flex-wrap gap-3">
              <Link href="/signup" className={primaryCta}>
                Create account
              </Link>
              <Link href="/login" className={secondaryCta}>
                Sign in
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm text-muted">
          <span>Paydeck</span>
          <span>Payments run on Solana. Paydeck does not hold funds.</span>
        </div>
      </footer>
    </>
  );
}
