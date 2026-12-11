"use client";

import { useState } from "react";
import { Button } from "@/components/ui";
import { Checkout } from "./checkout";
import { GuestInvoiceCheckout } from "./guest-invoice-checkout";

/** Signed in payer: the full multi token checkout, fresh from the server. */
export function AccountInvoiceCheckout({ reference, owedUsdcBaseUnits }: { reference: string; owedUsdcBaseUnits: string }) {
  return (
    <Checkout
      config={{
        orderUrl: "/api/payments/order",
        target: { invoiceReference: reference },
        guest: false,
        owedUsdcBaseUnits,
        summary: "Pay with any eligible token you hold. The merchant receives USDC. Use the wallet linked to your account.",
      }}
    />
  );
}

/** Signed out visitor on a payable invoice: pay as a guest (USDC only) or log in or sign up and come back here. */
export function InvoiceOptions({ reference, usdcMint, owedUsdcBaseUnits, loginHref }: { reference: string; usdcMint: string; owedUsdcBaseUnits: string; loginHref: string }) {
  const [guest, setGuest] = useState(false);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <Button variant={guest ? "primary" : "secondary"} aria-pressed={guest} onClick={() => setGuest(true)}>
          Pay as guest
        </Button>
        <a href={loginHref} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-5 text-sm font-semibold">
          Login / Sign up
        </a>
      </div>
      <p className="text-sm text-muted">Guests pay in USDC only. Log in to pay with other tokens you hold.</p>
      {guest && <GuestInvoiceCheckout reference={reference} usdcMint={usdcMint} owedUsdcBaseUnits={owedUsdcBaseUnits} />}
    </div>
  );
}
