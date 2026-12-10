import "server-only";
import { redirect } from "next/navigation";
import { onboardingState } from "./onboarding";
import { currentUser } from "./session";

/** For signed in pages. Redirects to login or onboarding until the account is complete. */
export async function requireAccount() {
  const user = await currentUser();
  if (!user) redirect("/login");
  const state = await onboardingState(user);
  if (state.stage !== "complete") redirect("/signup");
  return { user, state };
}

export async function requireMerchant() {
  const ctx = await requireAccount();
  if (ctx.state.accountType !== "merchant") redirect("/app");
  return ctx;
}
