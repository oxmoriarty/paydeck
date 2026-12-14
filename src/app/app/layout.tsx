import type { Viewport } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/features/shell/app-shell";
import { embeddedWalletsConfig, walletKindFor } from "@/server/embedded";
import { requireAccount } from "@/server/services/page-auth";

// Lets the bottom tab bar use the safe area inset on phones with a gesture bar.
export const viewport: Viewport = { viewportFit: "cover" };

/** The sidebar, top bar and bottom tab bar for every signed in page. Each page still checks access itself. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user, state } = await requireAccount();
  // The Deposit link shows only for a Paydeck wallet while embedded wallets are enabled.
  const deposit = embeddedWalletsConfig().enabled && (await walletKindFor(user.id)) === "embedded";
  return (
    <AppShell username={state.username} address={state.walletAddress} merchant={state.accountType === "merchant"} deposit={deposit}>
      {children}
    </AppShell>
  );
}
