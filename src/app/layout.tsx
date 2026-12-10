import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Paydeck", template: "%s | Paydeck" },
  description: "Non-custodial payments on Solana. Pay with any eligible token. Receive USDC in your own wallet.",
};

// Awaiting the connection makes every page render per request, which Next.js needs to apply the CSP nonce.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en">
      <body className="min-h-screen bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
