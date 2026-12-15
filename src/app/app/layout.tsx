import type { ReactNode } from "react";
import { AccountShell, SHELL_VIEWPORT } from "@/features/shell/account-shell";
import { requireAccount } from "@/server/services/page-auth";

export const viewport = SHELL_VIEWPORT;

/** The sidebar, top bar and bottom tab bar for every signed in page. Each page still checks access itself. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  return <AccountShell account={await requireAccount()}>{children}</AccountShell>;
}
