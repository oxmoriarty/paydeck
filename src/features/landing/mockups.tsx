import { ArrowUpRight, Check } from "lucide-react";
import { StatusBadge } from "@/components/ui";

/**
 * Static compositions that reuse the real interface patterns (Card surface, status badge, quote rows,
 * stepper). They contain no live data. Every value is a placeholder, and each mockup is captioned as
 * illustrative. Token amounts are never shown because they depend on live rates at payment time.
 */
function Frame({ label, caption, children }: { label: string; caption: string; children: React.ReactNode }) {
  return (
    <figure className="w-full">
      <div role="img" aria-label={label} className="select-none rounded-2xl border border-border bg-surface p-5 sm:p-6">
        <div aria-hidden className="space-y-4">
          {children}
        </div>
      </div>
      <figcaption className="mt-2 text-xs text-muted">{caption}</figcaption>
    </figure>
  );
}

function Row({ k, v, strong = false }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-sm">
      <dt className="text-muted">{k}</dt>
      <dd className={`text-right tabular-nums ${strong ? "font-semibold" : ""}`}>{v}</dd>
    </div>
  );
}

/** The Review payment step: recipient, token choice, estimate versus final amount. */
export function PaymentReviewMockup() {
  return (
    <Frame
      label="Illustrative mockup of the Review payment screen: recipient, chosen token, estimated and final amounts."
      caption="Illustrative example with placeholder values. Not real activity."
    >
      <div className="flex items-center justify-between text-sm">
        <span className="font-semibold">Review payment</span>
        <span className="text-muted">Step 3 of 3</span>
      </div>
      <dl className="space-y-2.5 rounded-lg border border-border bg-bg p-4">
        <Row k="To" v="@example" />
        <Row k="Amount owed" v="25.00 USD" strong />
        <Row k="You pay with" v="Token you choose" />
        <Row k="You pay (estimate)" v="Set at payment time" />
        <Row k="They receive in USDC" v="Confirmed after Solana finalizes" />
      </dl>
      <div className="flex min-h-11 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-text">Approve in your wallet</div>
      <p className="text-xs text-muted">The estimate can change until you sign. The final amount is read from Solana.</p>
    </Frame>
  );
}

/** Invoice creation form and the status list a merchant sees. */
export function InvoiceMockup() {
  return (
    <Frame
      label="Illustrative mockup of creating an invoice and the invoice status list."
      caption="Illustrative example with placeholder values. Not real customers or sales."
    >
      <div className="space-y-3 rounded-lg border border-border bg-bg p-4">
        <p className="text-sm font-semibold">New invoice</p>
        <div className="space-y-1">
          <p className="text-xs text-muted">Description</p>
          <div className="min-h-11 rounded-lg border border-border px-3 py-2.5 text-sm">Example service</div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <p className="text-xs text-muted">Amount</p>
            <div className="min-h-11 rounded-lg border border-border px-3 py-2.5 text-sm tabular-nums">100.00</div>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-muted">Currency</p>
            <div className="min-h-11 rounded-lg border border-border px-3 py-2.5 text-sm">USD</div>
          </div>
        </div>
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border bg-bg text-sm">
        {(
          [
            ["Example invoice A", "Paid"],
            ["Example invoice B", "Processing"],
            ["Example invoice C", "Underpaid"],
            ["Example invoice D", "Expired"],
          ] as const
        ).map(([name, status]) => (
          <li key={name} className="flex items-center justify-between gap-3 px-4 py-3">
            <span>{name}</span>
            <StatusBadge status={status} />
          </li>
        ))}
      </ul>
    </Frame>
  );
}

/** Mobile checkout shape for an invoice link. */
export function CheckoutMockup() {
  return (
    <Frame label="Illustrative mockup of the guest checkout confirmation states." caption="Illustrative example. Not a real payment.">
      <ol className="space-y-3 text-sm">
        {["Connect a wallet", "Choose a token", "Approve in your wallet", "Confirmed by Solana"].map((step, i) => (
          <li key={step} className="flex items-center gap-3">
            <span className={`flex size-6 items-center justify-center rounded-full border text-xs ${i === 3 ? "border-primary text-primary" : "border-border text-muted"}`}>
              {i === 3 ? <Check className="size-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={i === 3 ? "font-semibold" : ""}>{step}</span>
          </li>
        ))}
      </ol>
    </Frame>
  );
}

/** Hero picture: example balance card with two floating pieces. Placeholder values only, no live data. */
export function HeroMockup() {
  return (
    <div aria-hidden className="relative mx-auto w-full max-w-sm select-none py-10 md:max-w-md">
      <div className="absolute -left-6 top-6 size-40 rounded-full bg-primary/25 blur-3xl" />
      <div className="absolute -right-4 bottom-4 size-44 rounded-full bg-accent/25 blur-3xl" />
      <div className="lp-float relative">
        <div className="lp-tilt lp-gradient-bg rounded-3xl p-6 text-primary-text shadow-2xl shadow-primary/20">
          <p className="text-sm font-medium opacity-80">Balance</p>
          <p className="mt-1 text-4xl font-semibold tracking-tight">$2,480.00</p>
          <div className="mt-6 grid grid-cols-3 gap-2 text-center text-xs font-semibold">
            {["Pay", "Receive", "Activity"].map((a) => (
              <span key={a} className="rounded-xl bg-black/15 py-2">
                {a}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="absolute -bottom-1 -left-2 flex items-center gap-3 rounded-2xl border border-border bg-surface/95 p-3 pr-4 shadow-xl sm:-left-6">
        <span className="flex size-9 items-center justify-center rounded-full bg-accent/20 text-xs font-semibold text-accent">SA</span>
        <span className="text-sm leading-tight">
          <span className="block font-semibold">$42.00 paid</span>
          <span className="block text-xs text-muted">to @sarah</span>
        </span>
        <Check className="size-4 text-primary" />
      </div>
      <div className="absolute -top-1 right-0 flex items-center gap-1.5 rounded-full border border-border bg-surface/95 px-3 py-1.5 text-xs font-semibold shadow-xl sm:-right-4">
        Confirmed
        <ArrowUpRight className="size-3.5 text-primary" />
      </div>
    </div>
  );
}
