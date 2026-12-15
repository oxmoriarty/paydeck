import "server-only";
import type { User } from "@supabase/supabase-js";
import type { Viewport } from "next";
import type { ReactNode } from "react";
import { embeddedWalletsConfig, walletKindFor } from "@/server/embedded";
import { onboardingState, type OnboardingState } from "@/server/services/onboarding";
import { AppShell } from "./app-shell";

// Lets the bottom tab bar use the safe area inset on phones with a gesture bar.
export const SHELL_VIEWPORT: Viewport = { viewportFit: "cover" };

export type CompletedAccount = { user: User; state: Extract<OnboardingState, { stage: "complete" }> };

/**
 * The signed in viewer when their account is complete, or null (guest, or onboarding not finished). Never redirects,
 * so public pages can choose between the app shell and their standalone layout.
 */
export async function completedAccount(user: User | null): Promise<CompletedAccount | null> {
  if (!user) return null;
  const state = await onboardingState(user);
  return state.stage === "complete" ? { user, state } : null;
}

/** The sidebar, top bar and bottom tab bar around `children`. Shared by the /app layout and public pages seen by a signed in account. */
export async function AccountShell({ account, children }: { account: CompletedAccount; children: ReactNode }) {
  const { user, state } = account;
  // The Deposit link shows only for a Paydeck wallet while embedded wallets are enabled.
  const deposit = embeddedWalletsConfig().enabled && (await walletKindFor(user.id)) === "embedded";
  return (
    <AppShell username={state.username} address={state.walletAddress} merchant={state.accountType === "merchant"} deposit={deposit}>
      {children}
    </AppShell>
  );
}
