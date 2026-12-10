"use client";

import { Checkout } from "./checkout";

/** Guest capable. No account, only a wallet that can sign. */
export function InvoiceCheckout({ reference, owedUsdcBaseUnits }: { reference: string; owedUsdcBaseUnits: string }) {
  return (
    <Checkout
      config={{
        orderUrl: `/api/public/invoices/${reference}/payment-order`,
        target: {},
        guest: true,
        owedUsdcBaseUnits,
        summary: "Connect a Solana wallet. You do not need a Paydeck account.",
      }}
    />
  );
}
