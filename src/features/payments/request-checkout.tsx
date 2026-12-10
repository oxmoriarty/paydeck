"use client";

import { Checkout } from "./checkout";

export function RequestCheckout({ reference, owedUsdcBaseUnits, summary }: { reference: string; owedUsdcBaseUnits?: string; summary: string }) {
  return (
    <Checkout
      config={{ orderUrl: "/api/payments/order", target: { paymentRequestReference: reference }, guest: false, owedUsdcBaseUnits, summary }}
    />
  );
}
